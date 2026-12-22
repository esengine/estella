// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    LightGrid.cpp
 * @brief   The kernel behind LightGrid.hpp and what it is handed.
 */
#include "LightGrid.hpp"

#include "../../core/Log.hpp"
#include "../rhi/GfxDevice.hpp"

#include <algorithm>
#include <cstring>

namespace esengine {

namespace {

/// Cells of a row one workgroup fills, and how many such runs all the cells are.
constexpr u32 kRunCells = 16;
constexpr u32 kRuns = (TILE_COLUMNS * TILE_ROWS * LIGHT_GRID_SLICES + LIGHT_PLANE_COLUMNS * LIGHT_PLANE_ROWS) / kRunCells;
static_assert(TILE_COLUMNS == kRunCells && LIGHT_PLANE_COLUMNS % kRunCells == 0, "a run of cells must not leave its row");
static_assert(MAX_GRID_LIGHTS / 32 >= kRunCells, "a workgroup has an invocation for each cell of its run");
constexpr u32 kCells = TILE_COLUMNS * TILE_ROWS * LIGHT_GRID_SLICES + LIGHT_PLANE_COLUMNS * LIGHT_PLANE_ROWS;

/**
 * A workgroup is a run of cells and an invocation the thirty-two lights of one word, so a word is written once and nothing has to be
 * cleared. A light is a ball, and the planes round a cell cut it: what a cut leaves is a cap, and the ball round the cap's rim holds
 * it, so each step is on the safe side. `2e-6` is what a float projection of a place may be off by for each unit of its terms, on
 * this side and on the fragment's.
 */
constexpr const char* kKernels = R"WGSL(
struct Light { posDir : vec4f, color : vec4f, spot : vec4f, shadow : vec4f, shadowMap : vec4f, falloff : vec4f };
struct Lights { baked : array<vec4u, BAKED_ROWS>, lights : array<Light> };
struct View { x : vec4f, y : vec4f, w : vec4f, depth : vec4f, slicing : vec4f, counts : vec4u };
@group(0) @binding(0) var<uniform> V : View;
@group(0) @binding(1) var<storage, read> L : Lights;
@group(0) @binding(2) var<storage, read_write> cells : array<u32>;

var<workgroup> filled : array<atomic<u32>, RUN_CELLS>;

struct Ball { at : vec3f, reach : f32 };

// What of a ball lies where `plane` is not negative. A reach below zero is none of it.
fn cut(ball : Ball, plane : vec4f) -> Ball {
    let scale = inverseSqrt(max(dot(plane.xyz, plane.xyz), 1e-30));
    let parts = plane.xyz * ball.at;
    let size = abs(parts.x) + abs(parts.y) + abs(parts.z) + abs(plane.w);
    let past = -(parts.x + parts.y + parts.z + plane.w + size * 2e-6) * scale;
    if (past <= 0.0) { return ball; }
    if (past >= ball.reach) { return Ball(ball.at, -1.0); }
    return Ball(ball.at + plane.xyz * (scale * past), sqrt(ball.reach * ball.reach - past * past));
}

// What a point or a spot can reach: LightConstants.hpp's lightSphere, and in the plane the whole of the light round its place there.
fn reachOf(lamp : Light, flatLayer : bool) -> Ball {
    let reach = max(lamp.posDir.w, 0.0001) * 1.001 + 0.001;
    if (flatLayer) { return Ball(vec3f(lamp.posDir.xy, V.slicing.z), reach); }
    let at = vec3f(lamp.posDir.xy, lamp.shadow.z);
    if (lamp.posDir.z < 1.5) { return Ball(at, reach); }
    let aim = vec3f(lamp.spot.xy, lamp.shadow.w);
    let long = length(aim);
    let open = lamp.spot.w - 0.002;
    if (!(long > 1e-6) || !(open > 0.0)) { return Ball(at, reach); }
    let along = aim / long;
    if (open >= 0.70710678) {
        let half = reach / (2.0 * open);
        return Ball(at + along * half, half);
    }
    return Ball(at + along * (reach * open), reach * sqrt(max(1.0 - open * open, 0.0)));
}

// The depth slice `s` begins at, as LightSlicing cuts it.
fn sliceStart(s : f32) -> f32 {
    let at = ((s - 1.0) / f32(SLICES - 1u) - V.slicing.y) / V.slicing.x;
    return select(exp2(at), at, V.counts.w != 0u);
}

// A ball as the planes across the picture meet it: where its middle is along x and w, and what sizes one of them, x - s w.
struct Seen { x : f32, w : f32, reach : f32, xx : f32, xw : f32, ww : f32 };

fn seenAcross(ball : Ball) -> Seen {
    let x = V.x.xyz * ball.at;
    let w = V.w.xyz * ball.at;
    let xx = dot(V.x.xyz, V.x.xyz);
    let size = dot(abs(x) + abs(w), vec3f(1.0)) + abs(V.x.w) + abs(V.w.w);
    return Seen(dot(x, vec3f(1.0)) + V.x.w, dot(w, vec3f(1.0)) + V.w.w, ball.reach + size * 2e-6 * inverseSqrt(max(xx, 1e-30)),
                xx, dot(V.x.xyz, V.w.xyz), dot(V.w.xyz, V.w.xyz));
}

// Which of the four planes at `s` across the picture have some of the ball on their right (`side` 1) or their left (-1).
fn reaches(seen : Seen, s : vec4f, side : f32) -> vec4<bool> {
    let past = (seen.x - s * seen.w) * side;
    return (past >= vec4f(0.0)) | (past * past <= seen.reach * seen.reach * (seen.xx - 2.0 * s * seen.xw + s * s * seen.ww));
}

// `bit` for each of the four columns from `first` the ball reaches.
fn columnsOf(seen : Seen, first : u32, columns : f32, bit : u32) -> vec4u {
    let left = (f32(first) + vec4f(0.0, 1.0, 2.0, 3.0)) * 2.0 / columns - 1.0;
    let right = (f32(first) + vec4f(1.0, 2.0, 3.0, 4.0)) * 2.0 / columns - 1.0;
    return select(vec4u(0u), vec4u(bit), reaches(seen, left, 1.0) & reaches(seen, right, -1.0));
}

@compute @workgroup_size(WORDS)
fn sort(@builtin(workgroup_id) group : vec3u, @builtin(local_invocation_index) word : u32) {
    let run = group.x;
    let flatLayer = run >= SLICES * ROWS;
    // The plane's runs come after all the slices', several to a row.
    let plane = run - SLICES * ROWS;
    let runsAcross = PLANE_COLUMNS / RUN_CELLS;
    let layer = select(run / ROWS, SLICES, flatLayer);
    let row = select(run % ROWS, plane / runsAcross, flatLayer);
    let start = select(0u, plane % runsAcross, flatLayer) * RUN_CELLS;
    let rows = f32(select(ROWS, PLANE_ROWS, flatLayer));
    let columns = f32(select(COLUMNS, PLANE_COLUMNS, flatLayer));
    let low = V.y - (f32(row) * 2.0 / rows - 1.0) * V.w;
    let high = (f32(row + 1u) * 2.0 / rows - 1.0) * V.w - V.y;
    // A fiftieth of a slice wide either way: the fragment works its slice out by itself.
    let near = V.depth - vec4f(0.0, 0.0, 0.0, sliceStart(f32(layer) - 0.02));
    let far = vec4f(0.0, 0.0, 0.0, sliceStart(f32(layer) + 1.02)) - V.depth;
    var a = vec4u(0u);
    var b = vec4u(0u);
    var c = vec4u(0u);
    var d = vec4u(0u);
    // A view with no slices has no lights in space.
    let end = select(min(word * 32u + 32u, V.counts.x), 0u, !flatLayer && V.slicing.x == 0.0);
    for (var index = word * 32u; index < end; index++) {
        let lamp = L.lights[index];
        if (lamp.color.a == 0.0) { continue; }
        var ball = reachOf(lamp, flatLayer);
        // Behind the eye of a perspective nothing is seen.
        if (V.counts.w == 0u) { ball = cut(ball, V.w); }
        if (!flatLayer && layer > 0u) { ball = cut(ball, near); }
        if (!flatLayer && layer + 1u < SLICES) { ball = cut(ball, far); }
        ball = cut(cut(ball, low), high);
        if (ball.reach < 0.0) { continue; }
        let seen = seenAcross(ball);
        let bit = 1u << (index & 31u);
        a |= columnsOf(seen, start, columns, bit);
        b |= columnsOf(seen, start + 4u, columns, bit);
        c |= columnsOf(seen, start + 8u, columns, bit);
        d |= columnsOf(seen, start + 12u, columns, bit);
    }
    let first = (layer * COLUMNS * ROWS + row * u32(columns) + start) * V.counts.y;
    if (word + 1u < V.counts.y) {
        var found = array<vec4u, 4>(a, b, c, d);
        for (var i = 0u; i < RUN_CELLS; i++) {
            let bits = found[i >> 2u][i & 3u];
            cells[first + i * V.counts.y + 1u + word] = bits;
            if (bits != 0u) { atomicOr(&filled[i], 1u << word); }
        }
    }
    workgroupBarrier();
    if (word < RUN_CELLS) { cells[first + word * V.counts.y] = atomicLoad(&filled[word]); }
}
)WGSL";

}  // namespace

std::string LightGrid::kernelSource() {
    const auto constant = [](const char* name, u32 value) {
        return "const " + std::string(name) + " = " + std::to_string(value) + "u;\n";
    };
    return constant("COLUMNS", TILE_COLUMNS) + constant("ROWS", TILE_ROWS) + constant("SLICES", LIGHT_GRID_SLICES)
         + constant("PLANE_COLUMNS", LIGHT_PLANE_COLUMNS) + constant("PLANE_ROWS", LIGHT_PLANE_ROWS) + constant("RUN_CELLS", kRunCells)
         + constant("BAKED_ROWS", MAX_GRID_LIGHTS / 128) + constant("WORDS", MAX_GRID_LIGHTS / 32)
         + kKernels;
}

LightGridView lightGridView(const LightStore& lights, const glm::mat4& viewProjection, f32 planeZ) {
    const LightSlicing slicing = lights.slicingOf(viewProjection);
    LightGridView out;
    out.x = matrixRow(viewProjection, 0);
    out.y = matrixRow(viewProjection, 1);
    out.w = matrixRow(viewProjection, 3);
    out.depth = matrixRow(viewProjection, slicing.linear ? 2 : 3);
    out.slicing = {slicing.scale, slicing.bias, planeZ, 0.0f};
    const u32 count = lights.tiledCount();
    const u32 stride = 1 + (count + 31) / 32;
    out.counts = {count, stride, stride * kCells, slicing.linear ? 1u : 0u};
    return out;
}

LightGrid::~LightGrid() {
    const auto drop = [this](const Block& block) {
        if (block.buffer != BufferHandle::Invalid) device_.deleteBuffer(block.buffer);
    };
    drop(lights_);
    for (const Cells& cells : cells_) {
        drop(cells.words);
        drop(cells.run);
    }
    if (kernel_ != ComputeHandle::Invalid) device_.deleteCompute(kernel_);
}

bool LightGrid::available() {
    if (failed_ || !device_.isDeviceUsable() || !device_.supportsCompute()) return false;
    if (kernel_ != ComputeHandle::Invalid) return true;
    std::string log;
    const std::string source = kernelSource();
    kernel_ = device_.createCompute(GfxComputeSource{GfxShaderLanguage::WGSL, source.c_str(), "sort"}, &log);
    failed_ = kernel_ == ComputeHandle::Invalid;
    if (failed_) ES_LOG_ERROR("LightGrid: the kernel did not compile, a frame keeps its first lights only: {}", log);
    return !failed_;
}

bool LightGrid::reserve(Block& block, GfxBufferUsage usage, u32 bytes) {
    if (block.buffer != BufferHandle::Invalid && block.capacity >= bytes) return true;
    if (block.buffer != BufferHandle::Invalid) device_.deleteBuffer(block.buffer);
    const u32 wanted = std::max(bytes, block.capacity * 2);
    block.buffer = device_.createBuffer({usage, wanted, true}, GfxContent::transient(), nullptr);
    block.capacity = block.buffer == BufferHandle::Invalid ? 0 : wanted;
    return block.capacity != 0;
}

bool LightGrid::uploadLights(const LightStore& lights) {
    const auto list = lights.gridLights();
    const auto& baked = lights.gridBaked();
    packed_.resize(sizeof(baked) + list.size_bytes());
    std::memcpy(packed_.data(), baked.data(), sizeof(baked));
    std::memcpy(packed_.data() + sizeof(baked), list.data(), list.size_bytes());
    if (lights_on_.current() && packed_ == uploaded_) return true;
    if (!reserve(lights_, GfxBufferUsage::Storage, static_cast<u32>(packed_.size()))) return false;
    device_.updateBuffer(lights_.buffer, 0, packed_.data(), static_cast<u32>(packed_.size()));
    std::swap(uploaded_, packed_);
    lights_on_.takeSource(device_.deviceSource());
    ++lights_version_;
    return true;
}

void LightGrid::sort(LightView view, const LightStore& lights, const glm::mat4& viewProjection, f32 planeZ) {
    if (lights.gridLights().empty() || !available() || !uploadLights(lights)) return;
    Cells& cells = cells_[static_cast<usize>(view)];
    const LightGridView wanted = lightGridView(lights, viewProjection, planeZ);
    if (cells.filled.current() && cells.lights == lights_version_ && cells.view == wanted) return;
    cells.filled.clear();
    if (!reserve(cells.words, GfxBufferUsage::Storage, wanted.counts.z * 4u)
        || !reserve(cells.run, GfxBufferUsage::Uniform, sizeof(LightGridView))) return;
    device_.updateBuffer(cells.run.buffer, 0, &wanted, sizeof(wanted));
    const GfxComputeBinding bindings[] = {GfxComputeBinding::uniform(0, cells.run.buffer, 0, sizeof(LightGridView)),
                                          GfxComputeBinding::storageRead(1, lights_.buffer), GfxComputeBinding::storage(2, cells.words.buffer)};
    ++dispatches_;
    if (!device_.dispatchCompute(kernel_, bindings, 3, kRuns)) return;
    cells.view = wanted;
    cells.lights = lights_version_;
    cells.filled.takeSource(device_.deviceSource());
}

}  // namespace esengine
