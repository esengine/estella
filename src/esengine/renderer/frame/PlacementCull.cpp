// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PlacementCull.cpp
 * @brief   The kernels and the tables behind PlacementCull.hpp.
 */
#include "PlacementCull.hpp"

#include "../../core/Hash.hpp"
#include "../../core/Log.hpp"
#include "../draw/DrawList.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../rhi/ResidentRecords.hpp"
#include "OcclusionView.hpp"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace esengine {

namespace {

/// Instances one workgroup looks at, and one chunk of a set holds.
constexpr u32 kChunk = 64;
/// Instances the first page holds; each one after is twice the last, up to the second number. A set past it has a page of its own.
constexpr u32 kFirstPage = 4096;
constexpr u32 kLargestPage = 65536;
/// Instances resident at once, 176 bytes each. Past it a set is chosen on the CPU.
constexpr u32 kMaxResident = 1u << 20;
/// Frames a set's records wait to be asked for again.
constexpr u64 kIdleFrames = 240;
constexpr u32 kArgWords = 5;
/// One uniform block a page of records, at the offsets a uniform binding may start at.
constexpr u32 kRunStride = 256;
constexpr u32 kNone = ~0u;
/// Workgroups one dispatch may have: what every WebGPU device grants.
constexpr u32 kMaxGroups = 65535;
/// Farther than anything stands: what an infinite distance is to WGSL, which may assume there are none.
constexpr f32 kNever = 3.0e38f;
/// A set's `band` past its distance range.
constexpr u32 kDepthTested = 4;

/**
 * Three entry points over one set of tables. `mark` tests every instance and leaves two words of bits a chunk and level; `tally` runs
 * through the chunks of each merged draw in order, giving each the place its first instance goes and the draw its count; `scatter`
 * copies the records there. The order inside a draw is the order the sets hold, so a frame is the same picture every time it is drawn.
 * A row of `sets` is one set in one view, so the views of a schedule go through the kernels together.
 */
constexpr const char* kKernels = R"WGSL(
struct Run { firstChunk : vec4u };
struct View {
    planes : array<vec4f, 6>, eye : vec4f, receivers : array<vec4f, 6>, ray : vec4f, reach : vec4f, project : mat4x4f, grid : vec4f,
};
struct Bounds { centreRadius : vec4f, half : vec4f, at : vec4f };
struct SetRow { distances : vec4f, fadeShare : f32, shadowDistance : f32, band : u32, view : u32, segments : vec4u };
@group(0) @binding(0) var<uniform> R : Run;
@group(0) @binding(1) var<storage, read> bounds : array<Bounds>;
@group(0) @binding(3) var<storage, read> sets : array<SetRow>;
@group(0) @binding(4) var<storage, read> chunks : array<vec4u>;
@group(0) @binding(5) var<storage, read_write> segments : array<vec4u>;
@group(0) @binding(6) var<storage, read> draws : array<vec4u>;
@group(0) @binding(7) var<storage, read_write> args : array<u32>;
@group(0) @binding(8) var target_ : texture_storage_2d<rgba32float, write>;
@group(0) @binding(9) var<storage, read> views : array<View>;
@group(0) @binding(10) var<storage, read> cells : array<f32>;

const NONE = 0xffffffffu;
const HIDDEN = 3u;

// placement_fade::placementNumber.
fn numberOf(index : u32) -> f32 {
    var h = index * 0x9E3779B1u;
    h = h ^ (h >> 15u);
    h = h * 0x85EBCA77u;
    h = h ^ (h >> 13u);
    return f32(h >> 8u) * (1.0 / 16777216.0);
}

// placement_fade::placementFadedOut.
fn fadedOut(fadeShare : f32, drawDistance : f32, distance_ : f32, index : u32) -> bool {
    if (fadeShare <= 0.0) { return false; }
    let begins = drawDistance * (1.0 - min(fadeShare, 1.0));
    if (distance_ <= begins) { return false; }
    return numberOf(index) >= (drawDistance - distance_) / (drawDistance - begins);
}

// RenderCollectContext::castsIntoView, with Frustum::intersectsSweptSphere in it: the sphere swept along the light down to the lowest
// receiver stays outside one plane of what the shadows are drawn for.
fn castsIntoView(view : u32, centre : vec3f, size : f32) -> bool {
    let reach = views[view].reach;
    if (reach.y < 0.5) { return true; }
    let radius = size + reach.z;
    let ray = views[view].ray;
    var length_ = reach.x;
    if (ray.y < -1e-3) { length_ = min(length_, max(centre.y - ray.w + radius, 0.0) / -ray.y); }
    let end = centre + ray.xyz * length_;
    for (var p = 0u; p < 6u; p = p + 1u) {
        let plane = views[view].receivers[p];
        if (dot(plane.xyz, centre) + plane.w < -radius && dot(plane.xyz, end) + plane.w < -radius) { return false; }
    }
    return true;
}

// OcclusionView::hidden, with projectPoint in it: every texel the box covers is blocked nearer than its nearest corner. Divisions here
// may round otherwise than the CPU's, so the box is taken a hair larger and nearer: one that rests on what blocks it is drawn.
fn hidden(view : u32, centre : vec3f, half_ : vec3f) -> bool {
    let grid = views[view].grid;
    if (grid.x < 1.0) { return false; }
    var lo = grid.xx;
    var hi = vec2f(0.0);
    var nearest = 3.0e38;
    for (var i = 0u; i < 8u; i = i + 1u) {
        let side = select(vec3f(-1.0), vec3f(1.0), (vec3u(i) & vec3u(1u, 2u, 4u)) != vec3u(0u));
        let clip = views[view].project * vec4f(centre + side * half_, 1.0);
        if (!(clip.w > 1e-4)) { return false; }
        let ndc = clip.xyz / clip.w;
        if (grid.z > 0.0) {
            if (clip.w < grid.z) { return false; }
            nearest = min(nearest, -1.000001 / clip.w);
        } else {
            if (ndc.z < -1.0) { return false; }
            nearest = min(nearest, ndc.z - 1e-6);
        }
        let at = (ndc.xy + 1.0) * 0.5 * grid.x;
        lo = min(lo, at - 1e-3);
        hi = max(hi, at + 1e-3);
    }
    let a = max(vec2i(floor(lo)), vec2i(0));
    let b = min(vec2i(floor(hi)), vec2i(i32(grid.x) - 1));
    if (any(b < a)) { return false; }
    var level = 0u;
    var first = u32(grid.w);
    var width = u32(grid.x);
    while (level + 1u < u32(grid.y) && any((b >> vec2u(level)) - (a >> vec2u(level)) >= vec2i(4))) {
        first = first + width * width;
        width = width >> 1u;
        level = level + 1u;
    }
    let from_ = vec2u(a) >> vec2u(level);
    let to = vec2u(b) >> vec2u(level);
    for (var y = from_.y; y <= to.y; y = y + 1u) {
        for (var x = from_.x; x <= to.x; x = x + 1u) {
            if (cells[first + y * width + x] >= nearest) { return false; }
        }
    }
    return true;
}

// selectKeptPlacements' tests, in its order: the level the instance is drawn at, or HIDDEN.
fn levelOf(b : Bounds, index : u32, s : SetRow) -> u32 {
    let eye = views[s.view].eye;
    let centre = b.centreRadius.xyz;
    let radius = b.centreRadius.w;
    let drawDistance = s.distances.z;
    let minDistance = s.distances.w;
    let band = s.band & 3u;
    var origin = 0.0;
    if (eye.w > 0.5) {
        origin = distance(b.at.xyz, eye.xyz);
        let away = distance(centre, eye.xyz);
        if (drawDistance > 0.0) {
            if (band == 1u || band == 3u) {
                if (origin >= drawDistance) { return HIDDEN; }
            } else if (away - radius > drawDistance || fadedOut(s.fadeShare, drawDistance, away, index)) {
                return HIDDEN;
            }
        }
        if (minDistance > 0.0) {
            if (band == 2u || band == 3u) {
                if (origin < minDistance) { return HIDDEN; }
            } else if (away + radius < minDistance) {
                return HIDDEN;
            }
        }
        if (s.shadowDistance > 0.0 && away - radius > s.shadowDistance) { return HIDDEN; }
    }
    for (var p = 0u; p < 6u; p = p + 1u) {
        let plane = views[s.view].planes[p];
        if (dot(plane.xyz, centre) + plane.w < -dot(b.half.xyz, abs(plane.xyz))) { return HIDDEN; }
    }
    if (!castsIntoView(s.view, centre, radius)) { return HIDDEN; }
    if (s.band >= 4u && hidden(s.view, centre, b.half.xyz)) { return HIDDEN; }
    if (origin > s.distances.y) { return 2u; }
    if (origin > s.distances.x) { return 1u; }
    return 0u;
}

fn segmentOf(chunk : vec4u, level : u32) -> u32 {
    let first = sets[chunk.w].segments[level];
    return select(first + (chunk.y >> 6u), NONE, first == NONE);
}

var<workgroup> picked : array<atomic<u32>, 6>;

@compute @workgroup_size(64)
fn mark(@builtin(workgroup_id) group : vec3u, @builtin(local_invocation_index) i : u32) {
    let chunk = chunks[R.firstChunk.x + group.x];
    if (i < chunk.z) {
        let level = levelOf(bounds[chunk.x + i], chunk.y + i, sets[chunk.w]);
        if (level < HIDDEN) { atomicOr(&picked[level * 2u + (i >> 5u)], 1u << (i & 31u)); }
    }
    workgroupBarrier();
    if (i < 3u) {
        let at = segmentOf(chunk, i);
        if (at != NONE) { segments[at] = vec4u(atomicLoad(&picked[i * 2u]), atomicLoad(&picked[i * 2u + 1u]), 0u, 0u); }
    }
}

@compute @workgroup_size(1)
fn tally(@builtin(workgroup_id) group : vec3u) {
    let draw = draws[group.x];
    var drawn = 0u;
    for (var k = 0u; k < draw.y; k = k + 1u) {
        let at = draw.x + k;
        let bits = segments[at].xy;
        segments[at].z = draw.z + drawn;
        drawn = drawn + countOneBits(bits.x) + countOneBits(bits.y);
    }
    args[group.x * 5u + 1u] = drawn;
}

@compute @workgroup_size(64)
fn scatter(@builtin(workgroup_id) group : vec3u, @builtin(local_invocation_index) i : u32) {
    let chunk = chunks[R.firstChunk.x + group.x];
    if (i >= chunk.z) { return; }
    let bit = 1u << (i & 31u);
    for (var level = 0u; level < 3u; level = level + 1u) {
        let at = segmentOf(chunk, level);
        if (at == NONE) { continue; }
        let segment = segments[at];
        let high = i >= 32u;
        let word = select(segment.x, segment.y, high);
        if ((word & bit) == 0u) { continue; }
        let to = segment.z + countOneBits(word & (bit - 1u)) + select(0u, countOneBits(segment.x), high);
        // 256 records of eight texels a row.
        for (var t = 0u; t < 8u; t = t + 1u) {
            textureStore(target_, vec2u((to & 255u) * 8u + t, to >> 8u), recordTexel(chunk.x + i, t));
        }
        return;
    }
}
)WGSL";

/// Where scatter reads a record: a page of the sets' own, or the resident table.
constexpr const char* kFromPage = R"WGSL(
@group(0) @binding(2) var<storage, read> records : array<vec4f>;
fn recordTexel(at : u32, t : u32) -> vec4f { return records[at * 8u + t]; }
)WGSL";
constexpr const char* kFromTable = R"WGSL(
@group(0) @binding(2) var table : texture_2d<f32>;
fn recordTexel(at : u32, t : u32) -> vec4f { return textureLoad(table, vec2u((at & 255u) * 8u + t, at >> 8u), 0); }
)WGSL";

static_assert(MESH_INSTANCE_TEXELS == 8 && MESH_INSTANCE_TEXTURE_WIDTH == 2048, "scatter writes 256 records of eight texels a row");
static_assert(Frustum::kPlaneCount == 6, "the kernels test six planes");
static_assert(OcclusionView::kTestSpan == 4 && OcclusionView::kMinW == 1e-4f, "hidden() is OcclusionView's");

f32 finite(f32 distance) { return std::isfinite(distance) ? distance : kNever; }

template <typename T>
u32 byteSize(const std::vector<T>& table) { return static_cast<u32>(table.size() * sizeof(T)); }

template <typename T>
bool alike(const std::vector<T>& a, const std::vector<T>& b) {
    return a.size() == b.size() && std::memcmp(a.data(), b.data(), a.size() * sizeof(T)) == 0;
}

}  // namespace

PlacementCull::PlacementCull(GfxDevice& device, const ResidentRecords& table) : device_(device), table_(table), pages_(1) {}

PlacementCull::~PlacementCull() {
    const auto drop = [this](BufferHandle buffer) {
        if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
    };
    for (const Page& page : pages_) {
        drop(page.records);
        drop(page.bounds);
    }
    for (const ComputeHandle kernel : {mark_, count_, place_, place_tabled_}) {
        if (kernel != ComputeHandle::Invalid) device_.deleteCompute(kernel);
    }
}

bool PlacementCull::compile() {
    const auto make = [this](ComputeHandle& kernel, const char* entry, const char* from) {
        if (kernel != ComputeHandle::Invalid) return true;
        const std::string source = std::string(from) + kKernels;
        std::string log;
        kernel = device_.createCompute(GfxComputeSource{GfxShaderLanguage::WGSL, source.c_str(), entry}, &log);
        if (kernel == ComputeHandle::Invalid) ES_LOG_ERROR("PlacementCull: {} did not compile, instances are chosen on the CPU: {}", entry, log);
        return kernel != ComputeHandle::Invalid;
    };
    return make(mark_, "mark", kFromPage) && make(count_, "tally", kFromPage) && make(place_, "scatter", kFromPage)
        && make(place_tabled_, "scatter", kFromTable);
}

bool PlacementCull::available() {
    if (failed_ || !device_.isDeviceUsable() || !device_.supportsCompute() || !device_.supportsIndirectDraw()) return false;
    failed_ = !compile();
    return !failed_;
}

void PlacementCull::releaseUnused(u64 idleFrames) {
    for (auto it = entries_.begin(); it != entries_.end();) {
        if (it->second.lastFrame + idleFrames >= frame_) { ++it; continue; }
        vacate(it->second);
        it = entries_.erase(it);
    }
    for (u32 i = 0; i < pages_.size(); ++i) {
        Page& page = pages_[i];
        if (page.capacity == 0 || (i == kTablePage ? table_frame_ + idleFrames >= frame_ : page.used != 0)) continue;
        if (page.records != BufferHandle::Invalid) device_.deleteBuffer(page.records);
        device_.deleteBuffer(page.bounds);
        page = {};
    }
}

void PlacementCull::beginFrame(u64 frame) {
    frame_ = frame;
    releaseUnused(kIdleFrames);
}

void PlacementCull::followDevice() {
    if (stored_on_.current()) return;
    // A rebuilt device kept the handles and not what was in them.
    for (auto& [key, entry] : entries_) entry.version = 0;
    if (Page& page = pages_[kTablePage]; page.capacity != 0) {
        device_.deleteBuffer(page.bounds);
        page = {};
    }
    stored_on_.takeSource(device_.deviceSource());
}

bool PlacementCull::place(Entry& entry, u32 count) {
    const auto take = [&](u32 index) {
        Page& page = pages_[index];
        for (auto it = page.free.begin(); it != page.free.end(); ++it) {
            if (it->y < count) continue;
            entry.page = index;
            entry.first = it->x;
            entry.count = count;
            page.used += count;
            *it = {it->x + count, it->y - count};
            if (it->y == 0) page.free.erase(it);
            return true;
        }
        return false;
    };
    u32 resident = 0, largest = 0, vacant = static_cast<u32>(pages_.size());
    for (u32 i = kTablePage + 1; i < pages_.size(); ++i) {
        if (pages_[i].capacity == 0) { vacant = std::min(vacant, i); continue; }
        if (take(i)) return true;
        resident += pages_[i].capacity;
        largest = std::max(largest, pages_[i].capacity);
    }
    const u32 capacity = std::max(count, std::clamp(largest * 2, kFirstPage, kLargestPage));
    if (resident + capacity > kMaxResident) return false;
    Page page;
    page.capacity = capacity;
    page.free.push_back({0, capacity});
    page.records = device_.createBuffer({GfxBufferUsage::Storage, capacity * MESH_INSTANCE_STRIDE, true}, GfxContent::transient(), nullptr);
    page.bounds = device_.createBuffer({GfxBufferUsage::Storage, capacity * static_cast<u32>(sizeof(PlacementBounds)), true},
                                       GfxContent::transient(), nullptr);
    if (page.records == BufferHandle::Invalid || page.bounds == BufferHandle::Invalid) {
        for (const BufferHandle buffer : {page.records, page.bounds}) {
            if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
        }
        return false;
    }
    if (vacant == pages_.size()) pages_.push_back(std::move(page)); else pages_[vacant] = std::move(page);
    return take(vacant);
}

void PlacementCull::vacate(Entry& entry) {
    if (entry.count == 0) return;
    Page& page = pages_[entry.page];
    page.used -= entry.count;
    auto next = std::lower_bound(page.free.begin(), page.free.end(), entry.first, [](const glm::uvec2& run, u32 at) { return run.x < at; });
    next = page.free.insert(next, {entry.first, entry.count});
    if (const auto after = next + 1; after != page.free.end() && next->x + next->y == after->x) {
        next->y += after->y;
        page.free.erase(after);
    }
    if (next != page.free.begin()) {
        const auto before = next - 1;
        if (before->x + before->y == next->x) {
            before->y += next->y;
            page.free.erase(next);
        }
    }
    entry.count = 0;
}

PlacementCull::Entry* PlacementCull::resident(const PlacementCullSet& set) {
    Entry& entry = entries_[set.key];
    if (entry.count != set.count) {
        vacate(entry);
        entry.version = 0;
        if (!place(entry, set.count)) {
            // Only what no recent frame drew: the views of this one still read the rest.
            releaseUnused(1);
            Entry& again = entries_[set.key];
            if (!place(again, set.count)) {
                entries_.erase(set.key);
                return nullptr;
            }
            again.lastFrame = frame_;
            return &again;
        }
    }
    entry.lastFrame = frame_;
    return &entry;
}

PlacementCull::Entry* PlacementCull::tabled(const PlacementCullSet& set) {
    Page& page = pages_[kTablePage];
    if (page.capacity < table_.capacity()) {
        // As large as the table, which seldom grows; what the buffer before it held is filled in again.
        const u32 capacity = table_.capacity();
        if (page.bounds != BufferHandle::Invalid) device_.deleteBuffer(page.bounds);
        table_bounds_.resize(capacity);
        table_entries_.resize(capacity / ResidentRecords::GRAIN);
        page.bounds = device_.createBuffer({GfxBufferUsage::Storage, byteSize(table_bounds_), true}, GfxContent::transient(),
                                           table_bounds_.data());
        page.capacity = page.bounds == BufferHandle::Invalid ? 0 : capacity;
        if (page.capacity == 0) return nullptr;
    }
    table_frame_ = frame_;
    Entry& entry = table_entries_[set.resident / ResidentRecords::GRAIN];
    entry.first = set.resident;
    entry.count = set.count;
    return &entry;
}

void PlacementCull::store(Entry& entry, const PlacementCullSet& set) {
    const Page& page = pages_[entry.page];
    if (set.records) device_.updateBuffer(page.records, entry.first * MESH_INSTANCE_STRIDE, set.records, set.count * MESH_INSTANCE_STRIDE);
    else std::copy_n(bounds_scratch_.begin(), set.count, table_bounds_.begin() + entry.first);
    device_.updateBuffer(page.bounds, entry.first * static_cast<u32>(sizeof(PlacementBounds)), bounds_scratch_.data(),
                         set.count * static_cast<u32>(sizeof(PlacementBounds)));
    entry.version = set.version;
}

u64 PlacementCull::bytesUsed() const {
    u64 bytes = 0;
    for (const Page& page : pages_) {
        bytes += static_cast<u64>(page.capacity) * (sizeof(PlacementBounds) + (page.records == BufferHandle::Invalid ? 0 : MESH_INSTANCE_STRIDE));
    }
    return bytes;
}

PlacementSchedule::PlacementSchedule(PlacementCull& sets) : sets_(sets), device_(sets.device_) {}

PlacementSchedule::~PlacementSchedule() {
    for (const BufferHandle buffer : {run_buffer_, view_buffer_, cell_buffer_, set_buffer_, chunk_buffer_, bucket_buffer_, segment_buffer_, args_buffer_}) {
        if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
    }
    if (answer_ != ReadbackHandle::Invalid) device_.discardReadback(answer_);
}

bool PlacementSchedule::wouldChoose(u64 asker, u32 minimum) {
    return minimum != 0 && askers_[asker].seen >= minimum && sets_.available();
}

void PlacementSchedule::open(u64 asker, u32 minimum) {
    choosing_ = wouldChoose(asker, minimum);
    asker_ = asker;
    owed_ = false;
    spans_.clear();
    rows_.clear();
    slot_rows_.clear();
    input_.views.clear();
    input_.cells.clear();
    input_.sets.clear();
    input_.versions.clear();
    input_.buckets.clear();
    input_.args.clear();
    seen_ = reserved_ = segments_ = instances_ = dispatches_ = 0;
    sets_.followDevice();
}

void PlacementSchedule::addView(const PlacementView& view) {
    const auto planes = [](const Frustum& from, glm::vec4* to) {
        for (u32 i = 0; i < Frustum::kPlaneCount; ++i) to[i] = glm::vec4(from.planes[i].normal, from.planes[i].distance);
    };
    // Compared and hashed as bytes, of which it has none to spare.
    static_assert(sizeof(ViewRow) == 320 && sizeof(SetRow) == 48, "the kernels read both, packed");
    ViewRow& row = input_.views.emplace_back();
    row = {};
    planes(view.frustum, row.planes);
    if (view.eye) row.eye = glm::vec4(*view.eye, 1.0f);
    if (view.receivers) {
        planes(*view.receivers, row.receivers);
        row.ray = glm::vec4(view.ray, view.floor);
        row.reach = {view.reachCap, 1.0f, view.blur, 0.0f};
    }
    if (view.occlusion && !view.occlusion->empty()) {
        row.project = view.occlusion->viewProjection();
        row.grid = glm::vec4(static_cast<f32>(view.occlusion->size()), static_cast<f32>(view.occlusion->levels()),
                             view.occlusion->logNear(), static_cast<f32>(input_.cells.size()));
        for (const f32 cell : view.occlusion->pyramid()) input_.cells.push_back(std::min(cell, kNever));
    }
    spans_.push_back({static_cast<u32>(rows_.size()), static_cast<u32>(slot_rows_.size()), false});
}

void PlacementSchedule::add(const PlacementCull::Entry& entry, const PlacementCullSet& set) {
    ViewSpan& span = spans_.back();
    const u32 row = static_cast<u32>(rows_.size());
    rows_.push_back({set.key, entry.page, entry.first, set.count, set.slots});
    input_.versions.push_back(set.version);
    input_.sets.push_back({
        .distances = {finite(set.lod1Distance), finite(set.lod2Distance), finite(set.drawDistance), finite(set.minDistance)},
        .fadeShare = set.fadeShare,
        .shadowDistance = finite(set.shadowDistance),
        .band = set.distanceRange | (set.depthTested ? kDepthTested : 0u),
        .view = static_cast<u32>(spans_.size()) - 1u,
        .segments = glm::uvec4(kNone),
    });
    span.measures = span.measures || std::isfinite(set.lod1Distance) || std::isfinite(set.lod2Distance) || set.drawDistance > 0.0f
                 || set.minDistance > 0.0f || set.shadowDistance > 0.0f;
    for (u32 level = 0; level < 3; ++level) {
        if (set.slots[level] == PlacementCullSet::kNoSlot) continue;
        const u32 slot = span.firstSlot + set.slots[level];
        if (slot >= slot_rows_.size()) slot_rows_.resize(slot + 1, kNone);
        slot_rows_[slot] = row * 3 + level;
    }
    instances_ += set.count;
}

void PlacementSchedule::resolve(std::span<const DrawList> lists) {
    input_.buckets.clear();
    input_.args.clear();
    segments_ = 0;
    for (usize view = 0; view < lists.size() && view < spans_.size(); ++view) {
        const DrawList& list = lists[view];
        for (const DrawList::GpuDraw& draw : list.gpuDraws()) {
            const DrawCommand& cmd = list.command(draw.command);
            const u32 first = segments_;
            for (u32 slot = draw.firstSlot; slot != DrawList::kNoGpuSlot; slot = list.nextGpuSlot(slot)) {
                const u32 at = spans_[view].firstSlot + slot;
                const u32 row = at < slot_rows_.size() ? slot_rows_[at] : kNone;
                if (row == kNone) continue;
                input_.sets[row / 3].segments[static_cast<i32>(row % 3)] = segments_;
                segments_ += (rows_[row / 3].count + kChunk - 1) / kChunk;
            }
            input_.buckets.push_back({first, segments_ - first, cmd.vertex_byte_offset / MESH_INSTANCE_STRIDE, 0u});
            input_.args.insert(input_.args.end(), {cmd.index_count, 0u, cmd.index_offset, 0u, 0u});
        }
    }
    owed_ = segments_ != 0;
}

u64 PlacementSchedule::contentOf(u32 view) const {
    u64 h = hash::kFnv64Offset;
    if (view >= spans_.size()) return h;
    ViewRow row = input_.views[view];
    if (!spans_[view].measures) row.eye = {};
    // Where its cells are is up to the views before it.
    const auto cells = std::span(input_.cells).subspan(static_cast<usize>(row.grid.w), row.grid.x > 0.0f ? OcclusionView::cellCount(static_cast<u32>(row.grid.y)) : 0u);
    h = hash::combineWords(h, cells.data(), cells.size_bytes());
    row.grid.w = 0.0f;
    h = hash::combineWords(h, &row, sizeof(row));
    const usize end = view + 1 < spans_.size() ? spans_[view + 1].firstRow : rows_.size();
    for (usize r = spans_[view].firstRow; r < end; ++r) {
        h = hash::combine(h, rows_[r].key);
        h = hash::combine(h, input_.versions[r]);
        h = hash::combineWords(h, rows_[r].slots.data(), sizeof(rows_[r].slots));
        // All of it but where its segments are, which the views before this one have a say in.
        h = hash::combineWords(h, &input_.sets[r], offsetof(SetRow, view));
    }
    return h;
}

bool PlacementSchedule::write(BufferHandle& buffer, u32& capacity, GfxBufferUsage usage, const void* data, u32 bytes) {
    if (buffer == BufferHandle::Invalid || capacity < bytes) {
        const u32 wanted = std::max(bytes, std::max(capacity * 2, 4096u));
        if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
        buffer = device_.createBuffer({usage, wanted, true}, GfxContent::transient(), nullptr);
        capacity = buffer == BufferHandle::Invalid ? 0 : wanted;
        if (buffer == BufferHandle::Invalid) return false;
    }
    if (data) device_.updateBuffer(buffer, 0, data, bytes);
    return true;
}

void PlacementSchedule::ask() {
    if (asked_ || answer_ != ReadbackHandle::Invalid || !ran_.current()) return;
    answer_ = device_.requestBufferReadback(args_buffer_, 0, byteSize(last_.args));
    answer_asker_ = ran_for_;
    answer_args_.resize(last_.args.size());
    asked_ = true;
}

bool PlacementSchedule::needsRun(std::span<DrawList> lists, TextureHandle records, bool kept) {
    for (DrawList& list : lists) list.setGpuArguments(BufferHandle::Invalid);
    if (!owed_ || records == TextureHandle::Invalid) return false;

    input_.records = records;
    input_.runs.clear();
    input_.chunks.clear();
    page_rows_.resize(std::max(page_rows_.size(), sets_.pages_.size()));
    for (auto& rows : page_rows_) rows.clear();
    for (u32 r = 0; r < rows_.size(); ++r) page_rows_[rows_[r].page].push_back(r);
    for (u32 p = 0; p < page_rows_.size(); ++p) {
        const u32 begin = static_cast<u32>(input_.chunks.size());
        for (const u32 r : page_rows_[p]) {
            const Row& row = rows_[r];
            if (glm::uvec3(input_.sets[r].segments) == glm::uvec3(kNone)) continue;
            for (u32 i = 0; i < row.count; i += kChunk) {
                input_.chunks.push_back({row.first + i, i, std::min(kChunk, row.count - i), r});
            }
        }
        const u32 end = static_cast<u32>(input_.chunks.size());
        for (u32 at = begin; at < end; at += kMaxGroups) input_.runs.push_back({p, at, std::min(kMaxGroups, end - at)});
    }

    if (ran_.current() && kept && input_.records == last_.records && input_.runs == last_.runs
        && input_.versions == last_.versions && alike(input_.views, last_.views) && alike(input_.cells, last_.cells) && alike(input_.sets, last_.sets)
        && alike(input_.chunks, last_.chunks) && alike(input_.buckets, last_.buckets) && alike(input_.args, last_.args)) {
        owed_ = false;
        for (DrawList& list : lists) list.setGpuArguments(args_buffer_);
        return false;
    }
    return true;
}

bool PlacementSchedule::run(std::span<DrawList> lists) {
    ran_.clear();
    owed_ = false;
    run_blocks_.assign(input_.runs.size() * kRunStride, 0);
    for (usize i = 0; i < input_.runs.size(); ++i) std::memcpy(&run_blocks_[i * kRunStride], &input_.runs[i].firstChunk, sizeof(u32));
    if (!write(run_buffer_, run_capacity_, GfxBufferUsage::Uniform, run_blocks_.data(), byteSize(run_blocks_))
        || !write(view_buffer_, view_capacity_, GfxBufferUsage::Storage, input_.views.data(), byteSize(input_.views))
        || !write(cell_buffer_, cell_capacity_, GfxBufferUsage::Storage, input_.cells.empty() ? nullptr : input_.cells.data(),
                  byteSize(input_.cells))
        || !write(set_buffer_, set_capacity_, GfxBufferUsage::Storage, input_.sets.data(), byteSize(input_.sets))
        || !write(chunk_buffer_, chunk_capacity_, GfxBufferUsage::Storage, input_.chunks.data(), byteSize(input_.chunks))
        || !write(bucket_buffer_, bucket_capacity_, GfxBufferUsage::Storage, input_.buckets.data(), byteSize(input_.buckets))
        || !write(segment_buffer_, segment_capacity_, GfxBufferUsage::Storage, nullptr, segments_ * 16u)
        || !write(args_buffer_, args_capacity_, GfxBufferUsage::Indirect, input_.args.data(), byteSize(input_.args))) {
        return false;
    }

    const auto dispatch = [this](ComputeHandle kernel, std::span<const GfxComputeBinding> bindings, u32 groups) {
        ++dispatches_;
        return device_.dispatchCompute(kernel, bindings.data(), static_cast<u32>(bindings.size()), groups);
    };
    bool ran = true;
    device_.beginComputeBatch();
    for (u32 i = 0; i < input_.runs.size(); ++i) {
        const GfxComputeBinding bindings[] = {
            GfxComputeBinding::uniform(0, run_buffer_, i * kRunStride, sizeof(glm::uvec4)),
            GfxComputeBinding::storageRead(1, sets_.pages_[input_.runs[i].page].bounds),
            GfxComputeBinding::storageRead(3, set_buffer_),
            GfxComputeBinding::storageRead(4, chunk_buffer_),
            GfxComputeBinding::storage(5, segment_buffer_),
            GfxComputeBinding::storageRead(9, view_buffer_),
            GfxComputeBinding::storageRead(10, cell_buffer_),
        };
        ran = dispatch(sets_.mark_, bindings, input_.runs[i].count) && ran;
    }
    const GfxComputeBinding tally[] = {
        GfxComputeBinding::storage(5, segment_buffer_),
        GfxComputeBinding::storageRead(6, bucket_buffer_),
        GfxComputeBinding::storage(7, args_buffer_),
    };
    ran = dispatch(sets_.count_, tally, static_cast<u32>(input_.buckets.size())) && ran;
    for (u32 i = 0; i < input_.runs.size(); ++i) {
        const bool tabled = input_.runs[i].page == PlacementCull::kTablePage;
        const GfxComputeBinding bindings[] = {
            GfxComputeBinding::uniform(0, run_buffer_, i * kRunStride, sizeof(glm::uvec4)),
            tabled ? GfxComputeBinding::sampled(2, sets_.table_.texture())
                   : GfxComputeBinding::storageRead(2, sets_.pages_[input_.runs[i].page].records),
            GfxComputeBinding::storageRead(3, set_buffer_),
            GfxComputeBinding::storageRead(4, chunk_buffer_),
            GfxComputeBinding::storage(5, segment_buffer_),
            GfxComputeBinding::storageTexture(8, input_.records),
        };
        ran = dispatch(tabled ? sets_.place_tabled_ : sets_.place_, bindings, input_.runs[i].count) && ran;
    }
    device_.endComputeBatch();
    // Drawn only when every kernel ran: arguments half written would draw another frame's records.
    if (!ran) return false;
    ran_.takeSource(device_.deviceSource());
    ran_for_ = asker_;
    asked_ = false;
    std::swap(input_, last_);
    ask();
    for (DrawList& list : lists) list.setGpuArguments(args_buffer_);
    return true;
}

void PlacementSchedule::poll() {
    // A run that found the last answer still on its way asks here, once that has come.
    if (answer_ == ReadbackHandle::Invalid) return ask();
    const GfxReadbackStatus status = device_.pollReadback(answer_);
    if (status == GfxReadbackStatus::Pending) return;
    const ReadbackHandle handle = answer_;
    answer_ = ReadbackHandle::Invalid;
    if (status != GfxReadbackStatus::Ready) {
        device_.discardReadback(handle);
        return;
    }
    if (!device_.takeReadback(handle, answer_args_.data(), answer_args_.size() * sizeof(u32))) return;
    PlacementCullDrawn total;
    for (usize i = 0; i + kArgWords <= answer_args_.size(); i += kArgWords) {
        total.instances += answer_args_[i + 1];
        total.triangles += static_cast<u64>(answer_args_[i] / 3) * answer_args_[i + 1];
    }
    Asker& asker = askers_[answer_asker_];
    asker.drawn = total;
    asker.answered = true;
}

const PlacementCullDrawn* PlacementSchedule::drawn(u64 asker) const {
    const auto it = askers_.find(asker);
    return choosing_ && it != askers_.end() && it->second.answered ? &it->second.drawn : nullptr;
}

}  // namespace esengine
