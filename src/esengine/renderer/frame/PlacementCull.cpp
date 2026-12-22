// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PlacementCull.cpp
 * @brief   The kernels and the tables behind PlacementCull.hpp.
 */
#include "PlacementCull.hpp"

#include "../../core/Log.hpp"
#include "../draw/DrawList.hpp"
#include "../rhi/GfxDevice.hpp"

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
constexpr u32 kViewStride = 256;
constexpr u32 kNone = ~0u;
/// Farther than anything stands: what an infinite distance is to WGSL, which may assume there are none.
constexpr f32 kNever = 3.0e38f;

/**
 * Three entry points over one set of tables. `mark` tests every instance and leaves two words of bits a chunk and level; `tally` runs
 * through the chunks of each merged draw in order, giving each the place its first instance goes and the draw its count; `scatter`
 * copies the records there. The order inside a draw is the order the sets hold, so a frame is the same picture every time it is drawn.
 */
constexpr const char* kKernels = R"WGSL(
struct View { planes : array<vec4f, 6>, eye : vec4f, info : vec4u };
struct Bounds { centreRadius : vec4f, half : vec4f, at : vec4f };
struct SetRow { distances : vec4f, fade : vec4f, segments : vec4u };
@group(0) @binding(0) var<uniform> V : View;
@group(0) @binding(1) var<storage, read> bounds : array<Bounds>;
@group(0) @binding(2) var<storage, read> records : array<vec4f>;
@group(0) @binding(3) var<storage, read> sets : array<SetRow>;
@group(0) @binding(4) var<storage, read> chunks : array<vec4u>;
@group(0) @binding(5) var<storage, read_write> segments : array<vec4u>;
@group(0) @binding(6) var<storage, read> draws : array<vec4u>;
@group(0) @binding(7) var<storage, read_write> args : array<u32>;
@group(0) @binding(8) var target_ : texture_storage_2d<rgba32float, write>;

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

// selectKeptPlacements' tests, in its order: the level the instance is drawn at, or HIDDEN.
fn levelOf(b : Bounds, index : u32, s : SetRow) -> u32 {
    let centre = b.centreRadius.xyz;
    let radius = b.centreRadius.w;
    let drawDistance = s.distances.z;
    let minDistance = s.distances.w;
    let band = s.segments.w;
    var origin = 0.0;
    if (V.eye.w > 0.5) {
        origin = distance(b.at.xyz, V.eye.xyz);
        let away = distance(centre, V.eye.xyz);
        if (drawDistance > 0.0) {
            if (band == 1u || band == 3u) {
                if (origin >= drawDistance) { return HIDDEN; }
            } else if (away - radius > drawDistance || fadedOut(s.fade.x, drawDistance, away, index)) {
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
    }
    for (var p = 0u; p < 6u; p = p + 1u) {
        let plane = V.planes[p];
        if (dot(plane.xyz, centre) + plane.w < -dot(b.half.xyz, abs(plane.xyz))) { return HIDDEN; }
    }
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
    let chunk = chunks[V.info.x + group.x];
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
    let chunk = chunks[V.info.x + group.x];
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
            textureStore(target_, vec2u((to & 255u) * 8u + t, to >> 8u), records[(chunk.x + i) * 8u + t]);
        }
        return;
    }
}
)WGSL";

static_assert(MESH_INSTANCE_TEXELS == 8 && MESH_INSTANCE_TEXTURE_WIDTH == 2048, "scatter writes 256 records of eight texels a row");
static_assert(Frustum::kPlaneCount == 6, "the kernels test six planes");

f32 finite(f32 distance) { return std::isfinite(distance) ? distance : kNever; }

}  // namespace

PlacementCull::PlacementCull(GfxDevice& device) : device_(device) {}

PlacementCull::~PlacementCull() {
    const auto drop = [this](BufferHandle buffer) {
        if (buffer != BufferHandle::Invalid) device_.deleteBuffer(buffer);
    };
    for (const Page& page : pages_) {
        drop(page.records);
        drop(page.bounds);
    }
    for (const BufferHandle buffer : {view_buffer_, set_buffer_, chunk_buffer_, bucket_buffer_, segment_buffer_, args_buffer_}) drop(buffer);
    for (const ComputeHandle kernel : {mark_, count_, place_}) {
        if (kernel != ComputeHandle::Invalid) device_.deleteCompute(kernel);
    }
    if (answer_ != ReadbackHandle::Invalid) device_.discardReadback(answer_);
}

bool PlacementCull::compile() {
    const auto make = [this](ComputeHandle& kernel, const char* entry) {
        if (kernel != ComputeHandle::Invalid) return true;
        std::string log;
        kernel = device_.createCompute(GfxComputeSource{GfxShaderLanguage::WGSL, kKernels, entry}, &log);
        if (kernel == ComputeHandle::Invalid) ES_LOG_ERROR("PlacementCull: {} did not compile, instances are chosen on the CPU: {}", entry, log);
        return kernel != ComputeHandle::Invalid;
    };
    return make(mark_, "mark") && make(count_, "tally") && make(place_, "scatter");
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
    for (Page& page : pages_) {
        if (page.used != 0 || page.capacity == 0) continue;
        device_.deleteBuffer(page.records);
        device_.deleteBuffer(page.bounds);
        page = {};
    }
}

void PlacementCull::beginFrame(u64 frame) {
    frame_ = frame;
    pollAnswer();
    if (!entries_.empty()) releaseUnused(kIdleFrames);
}

void PlacementCull::beginView(u64 view, const Frustum& frustum, const glm::vec3* eye, u32 minimum) {
    view_ = view;
    seen_ = 0;
    choosing_ = minimum != 0 && views_[view].seen >= minimum && available();
    for (u32 i = 0; i < Frustum::kPlaneCount; ++i) block_.planes[i] = glm::vec4(frustum.planes[i].normal, frustum.planes[i].distance);
    block_.eye = eye ? glm::vec4(*eye, 1.0f) : glm::vec4(0.0f);
    rows_.clear();
    input_.sets.clear();
    input_.buckets.clear();
    input_.args.clear();
    slot_rows_.clear();
    for (Page& page : pages_) page.rows.clear();
    segments_ = instances_ = dispatches_ = 0;
    if (!stored_on_.current()) {
        // A rebuilt device kept the handles and not what was in them.
        for (auto& [key, entry] : entries_) entry.version = 0;
        ran_ = false;
        stored_on_.takeSource(device_.deviceSource());
    }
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
    for (u32 i = 0; i < pages_.size(); ++i) {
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

void PlacementCull::store(Entry& entry, const PlacementCullSet& set) {
    const Page& page = pages_[entry.page];
    device_.updateBuffer(page.records, entry.first * MESH_INSTANCE_STRIDE, set.records, set.count * MESH_INSTANCE_STRIDE);
    device_.updateBuffer(page.bounds, entry.first * static_cast<u32>(sizeof(PlacementBounds)), bounds_scratch_.data(),
                         set.count * static_cast<u32>(sizeof(PlacementBounds)));
    entry.version = set.version;
    ran_ = false;
}

void PlacementCull::add(Entry& entry, const PlacementCullSet& set) {
    const u32 row = static_cast<u32>(rows_.size());
    rows_.push_back({entry.page, entry.first, set.count, set.slots});
    pages_[entry.page].rows.push_back(row);
    SetRow data;
    data.distances = {finite(set.lod1Distance), finite(set.lod2Distance), finite(set.drawDistance), finite(set.minDistance)};
    data.fade = {set.fadeShare, 0.0f, 0.0f, 0.0f};
    data.segments = {kNone, kNone, kNone, set.distanceRange};
    input_.sets.push_back(data);
    for (u32 level = 0; level < 3; ++level) {
        const u32 slot = set.slots[level];
        if (slot == PlacementCullSet::kNoSlot) continue;
        if (slot >= slot_rows_.size()) slot_rows_.resize(slot + 1, kNone);
        slot_rows_[slot] = row * 3 + level;
    }
    instances_ += set.count;
}

void PlacementCull::resolve(const DrawList& list) {
    input_.buckets.clear();
    input_.args.clear();
    segments_ = 0;
    for (const DrawList::GpuDraw& draw : list.gpuDraws()) {
        const DrawCommand& cmd = list.command(draw.command);
        const u32 first = segments_;
        for (u32 slot = draw.firstSlot; slot != DrawList::kNoGpuSlot; slot = list.nextGpuSlot(slot)) {
            const u32 at = slot < slot_rows_.size() ? slot_rows_[slot] : kNone;
            if (at == kNone) continue;
            input_.sets[at / 3].segments[static_cast<i32>(at % 3)] = segments_;
            segments_ += (rows_[at / 3].count + kChunk - 1) / kChunk;
        }
        input_.buckets.push_back({first, segments_ - first, cmd.vertex_byte_offset / MESH_INSTANCE_STRIDE, 0u});
        input_.args.insert(input_.args.end(), {cmd.index_count, 0u, cmd.index_offset, 0u, 0u});
    }
}

bool PlacementCull::write(BufferHandle& buffer, u32& capacity, GfxBufferUsage usage, const void* data, u32 bytes) {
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

void PlacementCull::ask() {
    if (asked_ || answer_ != ReadbackHandle::Invalid) return;
    answer_ = device_.requestBufferReadback(args_buffer_, 0, static_cast<u32>(last_.args.size() * sizeof(u32)));
    answer_view_ = view_;
    answer_args_.resize(last_.args.size());
    asked_ = true;
}

bool PlacementCull::needsRun(DrawList& list, TextureHandle records, bool kept) {
    list.setGpuArguments(BufferHandle::Invalid);
    if (input_.buckets.empty() || segments_ == 0 || records == TextureHandle::Invalid) return false;

    input_.view = view_;
    input_.records = records;
    input_.runs.clear();
    input_.chunks.clear();
    input_.views.clear();
    for (u32 p = 0; p < pages_.size(); ++p) {
        const u32 begin = static_cast<u32>(input_.chunks.size());
        for (const u32 r : pages_[p].rows) {
            const Row& row = rows_[r];
            if (glm::uvec3(input_.sets[r].segments) == glm::uvec3(kNone)) continue;
            for (u32 i = 0; i < row.count; i += kChunk) {
                input_.chunks.push_back({row.first + i, i, std::min(kChunk, row.count - i), r});
            }
        }
        const u32 count = static_cast<u32>(input_.chunks.size()) - begin;
        if (count == 0) continue;
        block_.info = {begin, 0u, 0u, 0u};
        const usize at = input_.views.size();
        input_.views.resize(at + kViewStride);
        std::memcpy(input_.views.data() + at, &block_, sizeof(block_));
        input_.runs.push_back({p, begin, count});
    }

    const auto alike = [](const auto& a, const auto& b) {
        return a.size() == b.size() && std::memcmp(a.data(), b.data(), a.size() * sizeof(a[0])) == 0;
    };
    if (ran_ && kept && input_.view == last_.view && input_.records == last_.records && input_.runs == last_.runs
        && alike(input_.views, last_.views) && alike(input_.sets, last_.sets) && alike(input_.chunks, last_.chunks)
        && alike(input_.buckets, last_.buckets) && alike(input_.args, last_.args)) {
        ask();
        list.setGpuArguments(args_buffer_);
        return false;
    }
    return true;
}

void PlacementCull::run(DrawList& list) {
    ran_ = false;
    const auto bytes = [](const auto& table) { return static_cast<u32>(table.size() * sizeof(table[0])); };
    if (!write(view_buffer_, view_capacity_, GfxBufferUsage::Uniform, input_.views.data(), bytes(input_.views))
        || !write(set_buffer_, set_capacity_, GfxBufferUsage::Storage, input_.sets.data(), bytes(input_.sets))
        || !write(chunk_buffer_, chunk_capacity_, GfxBufferUsage::Storage, input_.chunks.data(), bytes(input_.chunks))
        || !write(bucket_buffer_, bucket_capacity_, GfxBufferUsage::Storage, input_.buckets.data(), bytes(input_.buckets))
        || !write(segment_buffer_, segment_capacity_, GfxBufferUsage::Storage, nullptr, segments_ * 16u)
        || !write(args_buffer_, args_capacity_, GfxBufferUsage::Indirect, input_.args.data(), bytes(input_.args))) {
        return;
    }

    const auto dispatch = [this](ComputeHandle kernel, std::span<const GfxComputeBinding> bindings, u32 groups) {
        ++dispatches_;
        return device_.dispatchCompute(kernel, bindings.data(), static_cast<u32>(bindings.size()), groups);
    };
    bool ran = true;
    device_.beginComputeBatch();
    for (u32 i = 0; i < input_.runs.size(); ++i) {
        const GfxComputeBinding bindings[] = {
            GfxComputeBinding::uniform(0, view_buffer_, i * kViewStride, sizeof(ViewBlock)),
            GfxComputeBinding::storageRead(1, pages_[input_.runs[i].page].bounds),
            GfxComputeBinding::storageRead(3, set_buffer_),
            GfxComputeBinding::storageRead(4, chunk_buffer_),
            GfxComputeBinding::storage(5, segment_buffer_),
        };
        ran = dispatch(mark_, bindings, input_.runs[i].count) && ran;
    }
    const GfxComputeBinding tally[] = {
        GfxComputeBinding::storage(5, segment_buffer_),
        GfxComputeBinding::storageRead(6, bucket_buffer_),
        GfxComputeBinding::storage(7, args_buffer_),
    };
    ran = dispatch(count_, tally, static_cast<u32>(input_.buckets.size())) && ran;
    for (u32 i = 0; i < input_.runs.size(); ++i) {
        const GfxComputeBinding bindings[] = {
            GfxComputeBinding::uniform(0, view_buffer_, i * kViewStride, sizeof(ViewBlock)),
            GfxComputeBinding::storageRead(2, pages_[input_.runs[i].page].records),
            GfxComputeBinding::storageRead(3, set_buffer_),
            GfxComputeBinding::storageRead(4, chunk_buffer_),
            GfxComputeBinding::storage(5, segment_buffer_),
            GfxComputeBinding::storageTexture(8, input_.records),
        };
        ran = dispatch(place_, bindings, input_.runs[i].count) && ran;
    }
    device_.endComputeBatch();
    // Drawn only when every kernel ran: arguments half written would draw another frame's records.
    if (!ran) return;
    ran_ = true;
    asked_ = false;
    std::swap(input_, last_);
    ask();
    list.setGpuArguments(args_buffer_);
}

void PlacementCull::pollAnswer() {
    if (answer_ == ReadbackHandle::Invalid) return;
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
    View& view = views_[answer_view_];
    view.drawn = total;
    view.answered = true;
}

const PlacementCullDrawn* PlacementCull::drawn(u64 view) const {
    const auto it = views_.find(view);
    return choosing_ && it != views_.end() && it->second.answered ? &it->second.drawn : nullptr;
}

u64 PlacementCull::bytesUsed() const {
    u64 bytes = 0;
    for (const Page& page : pages_) bytes += static_cast<u64>(page.capacity) * (MESH_INSTANCE_STRIDE + sizeof(PlacementBounds));
    return bytes;
}

}  // namespace esengine
