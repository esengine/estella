// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./DrawList.hpp"
#include "./BatchVertex.hpp"
#include "../store/MaterialStore.hpp"
#include "../store/InstanceConstants.hpp"
#include "../store/SkinConstants.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Hash.hpp"

#include <glm/glm.hpp>
#include <algorithm>
#include <bit>
#include <cstring>
#include <type_traits>

namespace esengine {

namespace {
// Sort indices instead of moving whole commands. Walking each bucket in submission
// order preserves equal keys, including transparent layers and nested UI masks.
void orderDraws(const std::vector<u64>& keys, std::vector<u32>& order, std::vector<u32>& scratch) {
    const u32 count = static_cast<u32>(keys.size());
    order.resize(count);
    for (u32 i = 0; i < count; ++i) order[i] = i;
    if (count < 512) {
        std::sort(order.begin(), order.end(), [&](u32 a, u32 b) {
            return keys[a] < keys[b] || (keys[a] == keys[b] && a < b);
        });
        return;
    }

    // A moving camera often changes only depth. Skip every constant byte,
    // without depending on a particular sort key layout.
    u64 varying = 0;
    for (const u64 key : keys) varying |= key ^ keys.front();
    scratch.resize(count);
    for (u32 shift = 0; varying; shift += 8, varying >>= 8) {
        if (!(varying & 255u)) continue;
        u32 offsets[256]{};
        const auto bucket = [shift](u64 key) { return (key >> shift) & 255u; };
        for (const u64 key : keys) ++offsets[bucket(key)];
        u32 start = 0;
        for (auto& offset : offsets) {
            const u32 size = offset;
            offset = start;
            start += size;
        }
        for (const u32 index : order) scratch[offsets[bucket(keys[index])]++] = index;
        order.swap(scratch);
    }
}

/// relocateInstance: the first record of a run lands wherever the pool has room.
constexpr u32 NO_EXPECTED_OFFSET = 0xFFFFFFFFu;

static_assert((1u << BATCH_SLOT_BITS) == MAX_CMD_TEXTURE_SLOTS);

void rewriteTexIndex(TransientBufferPool& pool, const DrawCommand& cmd, i32 slot) {
    auto* verts = reinterpret_cast<BatchVertex*>(pool.vertexData(LayoutId::Batch) + cmd.vertex_byte_offset);
    for (u32 k = 0; k < cmd.vertex_count; ++k) verts[k].texIndex = withTextureSlot(verts[k].texIndex, slot);
}

/// A draw of several textures (a run pushed whole) joining a head: each vertex's slot moved to where its texture is in the head.
void remapTexIndex(TransientBufferPool& pool, const DrawCommand& cmd, const i32* slots) {
    auto* verts = reinterpret_cast<BatchVertex*>(pool.vertexData(LayoutId::Batch) + cmd.vertex_byte_offset);
    for (u32 k = 0; k < cmd.vertex_count; ++k) {
        const i32 own = static_cast<i32>(verts[k].texIndex) & ((1 << BATCH_SLOT_BITS) - 1);
        verts[k].texIndex = withTextureSlot(verts[k].texIndex, slots[own]);
    }
}

/// How many of @p source's textures @p head does not hold yet.
u32 texturesNew(const DrawCommand& head, const DrawCommand& source) {
    u32 fresh = 0;
    for (u8 s = 0; s < source.texture_count; ++s) {
        const auto* end = head.texture_ids + head.texture_count;
        if (std::find(head.texture_ids, end, source.texture_ids[s]) == end) ++fresh;
    }
    return fresh;
}

/**
 * Copy a draw's instance records to the end of the stream. When appending to
 * a run, require the allocation to start immediately after its existing records.
 */
bool relocateInstance(TransientBufferPool& pool, DrawCommand& cmd, u32 expectedAt) {
    // Every record of the draw: one for an entity, as many as it has instances for a set of placements.
    const u32 bytes = cmd.instance_stride * std::max(cmd.instance_count, 1u);
    const u32 at = pool.allocVertices(LayoutId::MeshInstance, bytes);
    if (expectedAt != NO_EXPECTED_OFFSET && at != expectedAt) return false;
    // After the alloc: growing the staging can move it.
    auto* dst = pool.meshRecordData(at, bytes);
    const auto* src = std::as_const(pool).vertexData(LayoutId::MeshInstance) + cmd.vertex_byte_offset;
    std::memmove(dst, src, bytes);
    cmd.vertex_byte_offset = at;
    return true;
}

bool joinBatchIndexRanges(TransientBufferPool& pool, DrawCommand& head, DrawCommand& next) {
    const u32 used = pool.indicesUsed(LayoutId::Batch);
    const u32 vertexBytes = pool.vertexBytesUsed(LayoutId::Batch);
    const u32 stride = pool.vertexStride(LayoutId::Batch);
    if (stride == 0) return false;
    const auto owned = [&](const DrawCommand& cmd) {
        return cmd.vertex_buffer == BufferHandle::Invalid && cmd.index_buffer == BufferHandle::Invalid
            && cmd.index_count != 0 && cmd.index_offset <= used && cmd.index_count <= used - cmd.index_offset
            && cmd.vertex_byte_offset <= vertexBytes
            && cmd.vertex_count <= (vertexBytes - cmd.vertex_byte_offset) / stride;
    };
    if (!owned(head) || !owned(next) || head.depth_bias != next.depth_bias
        || head.topology != next.topology) return false;
    u32 at;
    if (head.index_offset + head.index_count != used) {
        if (!pool.copyIndexRange(LayoutId::Batch, head.index_offset, head.index_count, at)) return false;
        head.index_offset = at;
    }
    if (!pool.copyIndexRange(LayoutId::Batch, next.index_offset, next.index_count, at)) return false;
    next.index_offset = at;
    return head.index_offset + head.index_count == next.index_offset;
}
}  // namespace

void DrawList::clear() {
    explicit_sample_coverage_ = false;
    commands_.clear();
    entity_counts_.fill(0);
    skin_matrices_.clear();
    morph_shapes_.clear();
    traffic_.clear();
    traffic_content_.clear();
    probes_.clear();
    planar_.clear();
    clips_.clear();
    probe_slots_.clear();
    gpu_slots_.clear();
    gpu_draws_.clear();
    gpu_arguments_ = BufferHandle::Invalid;
    run_entities_.clear();
    run_first_.clear();
    run_members_.clear();
    held_.clear();
    premerged_ = 0;
    merged_draw_calls_ = 0;
    skipped_for_program_ = 0;
    depth_required_ = false;
    ui_stencil_required_ = false;
}

u32 DrawList::addSkinMatrices(const glm::mat4* matrices, u32 count) {
    const u32 at = static_cast<u32>(skin_matrices_.size());
    skin_matrices_.insert(skin_matrices_.end(), matrices, matrices + count);
    return at;
}

u32 DrawList::addMorphShapes(const MorphConstants& shapes) {
    morph_shapes_.push_back(shapes);
    return static_cast<u32>(morph_shapes_.size());
}

u32 DrawList::addTraffic(const traffic::TrafficConstants& said, u64 content) {
    traffic_.push_back(said);
    traffic_content_.push_back(content);
    return static_cast<u32>(traffic_.size());
}

u32 DrawList::addProbe(const ProbeConstants& probe) {
    probes_.push_back(probe);
    return static_cast<u32>(probes_.size());
}

u32 DrawList::addProbes(std::span<const ProbeConstants> probes) {
    const u32 at = static_cast<u32>(probes_.size());
    probes_.insert(probes_.end(), probes.begin(), probes.end());
    return at + 1u;
}

void DrawList::push(const DrawCommand& cmd) {
    // Accumulated where commands ENTER, not scanned where the answer is wanted:
    // push is the one funnel every render path goes through, so a path added
    // later cannot produce a depth draw this fails to count. See needsDepth.
    depth_required_ = depth_required_ || cmd.depth_test || cmd.depth_write;
    const auto type = static_cast<u32>(cmd.type);
    if (type < entity_counts_.size()) entity_counts_[type] += cmd.entity_count;
    commands_.push_back(cmd);
    ui_stencil_required_ = ui_stencil_required_ || (cmd.state_flags & CMD_STATE_UI_STENCIL);
}

void DrawList::pushRun(DrawCommand cmd, std::span<const Entity> members) {
    if (members.size() > 1) {
        cmd.members_at = static_cast<u32>(run_members_.size());
        cmd.entity_count = static_cast<u32>(members.size());
        run_members_.insert(run_members_.end(), members.begin(), members.end());
        premerged_ += cmd.entity_count - 1;
    }
    push(cmd);
}

void DrawList::joinGpuSlots(const DrawCommand& head, const DrawCommand& source) {
    GpuSlot& first = gpu_slots_[head.gpu_slot - 1];
    const u32 joined = source.gpu_slot - 1;
    gpu_slots_[first.last == kNoGpuSlot ? head.gpu_slot - 1 : first.last].next = joined;
    first.last = joined;
}

u32 DrawList::gatherGpuDraws() {
    gpu_draws_.clear();
    if (gpu_slots_.empty()) return 0;
    u32 records = 0;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (commands_[i].gpu_slot == 0) continue;
        gpu_draws_.push_back({i, commands_[i].gpu_slot - 1});
        records += commands_[i].instance_count;
    }
    return records;
}

void DrawList::settle(std::span<DrawList> lists, TransientBufferPool& pool) {
    // The entries of what is drawn from the kept records lie beside those: room for every list's, or all of it is drawn from copies in
    // the pool, as what moves is.
    u32 kept = 0;
    for (const DrawList& list : lists) kept += ResidentRecords::roomFor(list.resident_count_ * sizeof(glm::vec4));
    if (kept != 0 && !pool.resident()->reserve(kept)) {
        for (DrawList& list : lists) list.copyResident(pool);
    }
    // The kernels' records next, for the entries say where each draw's start: past everything the lists stage, entries included.
    u32 records = 0, staged = 0;
    for (DrawList& list : lists) {
        records += list.gatherGpuDraws();
        staged += (list.entries_ + list.shape_texels_) * 16u + MESH_INSTANCE_STRIDE;
    }
    if (records != 0) {
        u32 offset = pool.reserveGpuMeshRecords(records, staged), arguments = 0;
        for (DrawList& list : lists) {
            for (const GpuDraw& draw : list.gpu_draws_) {
                DrawCommand& cmd = list.commands_[draw.command];
                cmd.vertex_byte_offset = offset;
                offset += cmd.instance_count * MESH_INSTANCE_STRIDE;
                list.gpu_slots_[draw.firstSlot].arguments = arguments;
                arguments += GPU_DRAW_ARGUMENT_BYTES;
            }
        }
    }
    // Before the pool uploads: the entries are texels of the same record texture the records are.
    for (DrawList& list : lists) list.writeEntries(pool, list.entries_, list.resident_count_, list.shape_texels_);
}

void DrawList::copyResident(TransientBufferPool& pool) {
    if (resident_count_ == 0) return;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        DrawCommand& cmd = commands_[i];
        if (cmd.resident == 0) continue;
        const u8* kept = pool.resident()->record(cmd.vertex_byte_offset / MESH_INSTANCE_STRIDE);
        cmd.vertex_byte_offset = pool.appendVertices(LayoutId::MeshInstance, kept, cmd.instance_count * cmd.instance_stride);
        cmd.resident = 0;
    }
    entries_ += resident_count_;
    resident_count_ = 0;
}

void DrawList::merge(TransientBufferPool& pool) {
    entries_ = resident_count_ = shape_texels_ = 0;
    u32 count = static_cast<u32>(commands_.size());
    if (count == 0) {
        merged_draw_calls_ = 0;
        merged_away_ = 0;
        run_length_.clear();
        entry_texel_.clear();
        gpu_draws_.clear();
        std::fill(std::begin(breaks_), std::end(breaks_), 0u);
        return;
    }

    // The order the keys give is the order the last frame's identical keys gave: the sort below is a function of the key sequence alone, so a
    // frame whose keys match is not sorted again. Sprites that move rarely change their key (2D keys hold layer, shader, blend and material, not
    // where a sprite is), which makes this the common frame.
    bool sameKeys = sorted_keys_.size() == count;
    for (u32 i = 0; sameKeys && i < count; ++i) sameKeys = sorted_keys_[i] == commands_[i].sort_key;
    ES_PROFILE_COUNTER("batch.sortReused", sameKeys ? 1 : 0);
    if (!sameKeys) {
        sorted_keys_.resize(count);
        for (u32 i = 0; i < count; ++i) {
            sorted_keys_[i] = commands_[i].sort_key;
        }
        keys_in_order_ = std::is_sorted(sorted_keys_.begin(), sorted_keys_.end());
        if (!keys_in_order_) orderDraws(sorted_keys_, sort_order_, sort_scratch_);
    }

    // Consume the sort permutation directly. On a reordered frame only run heads need to be copied into the final list.
    bool reordered = !keys_in_order_;

    // Sorted UI order is a preorder walk. Reuse each mask's exact geometry to
    // restore its parent when the walk leaves that subtree; no new vertices,
    // rectangular approximation, or per-depth texture is needed.
    if (ui_stencil_required_) {
        stencil_commands_scratch_.clear();
        stencil_stack_scratch_.clear();
        stencil_level_first_.clear();
        const auto leaveMask = [&]() {
            const u32 first = stencil_level_first_.back();
            stencil_level_first_.pop_back();
            while (stencil_stack_scratch_.size() > first) {
                stencil_commands_scratch_.push_back(stencil_stack_scratch_.back());
                auto& restore = stencil_commands_scratch_.back();
                stencil_stack_scratch_.pop_back();
                restore.state_flags |= restore.stencil_depth == 1
                    ? CMD_STATE_STENCIL_ZERO : CMD_STATE_STENCIL_DECREMENT;
                restore.entity_count = 0;
                restore.entity = INVALID_ENTITY;
                restore.depth_test = false;
                restore.depth_write = false;
            }
        };
        for (u32 i = 0; i < count; ++i) {
            const DrawCommand& source = commands_[reordered ? sort_order_[i] : i];
            const bool ui = (source.state_flags & CMD_STATE_UI_STENCIL) != 0;
            const bool mask = ui && (source.state_flags & CMD_STATE_STENCIL_WRITE);
            const bool continuation = mask && !stencil_stack_scratch_.empty()
                && stencil_stack_scratch_.back().entity == source.entity
                && stencil_stack_scratch_.back().stencil_depth == source.stencil_depth;
            const u32 wanted = ui ? source.stencil_depth - (mask && !continuation ? 1 : 0) : 0;
            while (stencil_level_first_.size() > wanted) leaveMask();
            // A culled or absent mask cannot license a child's draw against stale
            // attachment values. A later root can still enter normally.
            if (ui && stencil_level_first_.size() != wanted) continue;
            stencil_commands_scratch_.push_back(source);
            auto& command = stencil_commands_scratch_.back();
            if (mask) {
                if (!continuation) {
                    stencil_level_first_.push_back(static_cast<u32>(stencil_stack_scratch_.size()));
                }
                stencil_stack_scratch_.push_back(command);
                command.depth_test = false;
                command.depth_write = false;
                if (command.stencil_depth > 1) {
                    command.state_flags |= CMD_STATE_STENCIL_INCREMENT;
                    --command.stencil_ref;
                }
            }
        }
        while (!stencil_level_first_.empty()) leaveMask();
        commands_.swap(stencil_commands_scratch_);
        count = static_cast<u32>(commands_.size());
        reordered = false;
    }

    merged_draw_calls_ = 0;
    run_entities_.clear();
    run_first_.clear();
    // Choose the walk once so already ordered lists can still compact in place without a per-command order check.
    u32 entries = 0, residentEntries = 0, shapeTexels = 0;
    const auto mergeCommands = [&](auto order) {
        constexpr bool usePermutation = decltype(order)::value;
        auto& output = usePermutation ? sorted_scratch_ : commands_;
        if constexpr (usePermutation) output.clear();
        u32 writeIdx = 0;
        u32 breaks[static_cast<u32>(BatchBreak::Count)] = {};

        for (u32 i = 0; i < count; ++i) {
            DrawCommand& source = commands_[usePermutation ? sort_order_[i] : i];
            bool didMerge = false;
            BatchBreak blocker = BatchBreak::RunStart;
            if (writeIdx > 0) {
                DrawCommand& head = output[writeIdx - 1];
                blocker = head.mergeBlocker(source);
                // Reject a new sampler before moving indices: a full run cannot
                // use that copy. Existing samplers still fit at the slot ceiling.
                if ((blocker == BatchBreak::None || blocker == BatchBreak::IndexGap)
                    && head.layout_id == LayoutId::Batch && source.texture_count >= 1
                    && head.texture_count + texturesNew(head, source) > head.textureSlotBudget()) {
                    blocker = BatchBreak::TextureSlots;
                }
                if (blocker == BatchBreak::IndexGap && head.layout_id == LayoutId::Batch
                    && joinBatchIndexRanges(pool, head, source)) {
                    blocker = head.mergeBlocker(source);
                }
                if (blocker == BatchBreak::None && head.gpu_slot != 0) {
                    // Nothing to move: the kernel writes the two one after the other.
                    joinGpuSlots(head, source);
                    head.instance_count += source.instance_count;
                    head.entity_count += source.entity_count;
                    didMerge = true;
                } else if (blocker == BatchBreak::None && head.instance_count != 0) {
                    const u32 headBytes = head.instance_count * head.instance_stride;
                    const u32 headEnd = head.vertex_byte_offset + headBytes;
                    bool ok = source.vertex_byte_offset == headEnd;
                    if (head.resident != 0) {
                        // One that did not follow the head was refused by mergeBlocker: kept records are not moved.
                        head.resident = hash::combine(head.resident, source.resident) | 1u;
                    } else if (!ok) {
                        // Sorting can separate records of the same geometry. Append
                        // them at the tail, moving the prefix only if it is elsewhere.
                        if (headEnd != pool.vertexBytesUsed(LayoutId::MeshInstance)) {
                            relocateInstance(pool, head, NO_EXPECTED_OFFSET);
                        }
                        ok = relocateInstance(pool, source, head.vertex_byte_offset + headBytes);
                    }
                    if (ok) {
                        if (head.probe_base != 0 || source.probe_index != 0) recordProbes(head, head.instance_count, source);
                        head.instance_count += source.instance_count;
                        head.entity_count += source.entity_count;
                        didMerge = true;
                    } else {
                        blocker = BatchBreak::Instanced;
                    }
                } else if (blocker == BatchBreak::None) {
                    if (head.layout_id == LayoutId::Batch && source.texture_count >= 1) {
                        // Multi-texture: give this command's texture a slot in the head's set
                        // (or bail to a new draw if all 8 slots are taken), then stamp its verts.
                        const u8 slotBudget = head.textureSlotBudget();
                        if (source.texture_count > 1) {
                            // Checked above to fit whole: every one of its textures takes a slot in the head.
                            i32 slots[MAX_CMD_TEXTURE_SLOTS];
                            for (u8 s = 0; s < source.texture_count; ++s) slots[s] = head.addTextureSlot(source.texture_ids[s], slotBudget);
                            remapTexIndex(pool, source, slots);
                            head.index_count += source.index_count;
                            head.entity_count += source.entity_count;
                            didMerge = true;
                        } else if (i32 slot = head.addTextureSlot(source.texture_ids[0], slotBudget); slot >= 0) {
                            // Staging verts default to texIndex 0, so only a non-zero slot
                            // needs the per-vertex rewrite; a same-texture merge reuses
                            // slot 0 and is already correct.
                            if (slot != 0) rewriteTexIndex(pool, source, slot);
                            head.index_count += source.index_count;
                            head.entity_count += source.entity_count;
                            didMerge = true;
                        } else {
                            blocker = BatchBreak::TextureSlots;
                        }
                    } else {
                        head.index_count += source.index_count;
                        head.entity_count += source.entity_count;
                        didMerge = true;
                    }
                }
            }
            if (!didMerge) {
                if constexpr (usePermutation) output.push_back(source);
                else if (writeIdx != i) output[writeIdx] = source;
                DrawCommand& head = output[writeIdx];
                run_first_.push_back(static_cast<u32>(run_entities_.size()));
                // A merge may relocate the records, but never changes whether the
                // head needs an entry. Count here while the draw is already hot.
                if (readsRecords(head)) {
                    ++(head.resident != 0 ? residentEntries : entries);
                    if (head.morph_index) shapeTexels += 1u + static_cast<u32>(morph_shapes_[head.morph_index - 1].info.x);
                }
                head.probe_base = 0;
                if (head.probe_index != 0) recordProbes(head, 0, head);
                head.break_reason = blocker;
                ++breaks[static_cast<u32>(blocker)];
                // The run head owns slot 0; staging verts already default to texIndex 0,
                // so it needs no rewrite (this is the common single-texture case).
                ++writeIdx;
            }
            if (source.members_at != ~0u) {
                const auto first = run_members_.begin() + source.members_at;
                run_entities_.insert(run_entities_.end(), first, first + source.entity_count);
            } else if (source.entity != INVALID_ENTITY) {
                run_entities_.push_back(source.entity);
            }
        }
        if constexpr (usePermutation) commands_.swap(output);
        else commands_.resize(writeIdx);
        merged_draw_calls_ = writeIdx;
        std::copy(std::begin(breaks), std::end(breaks), std::begin(breaks_));
    };
    if (reordered) mergeCommands(std::true_type{});
    else mergeCommands(std::false_type{});

    merged_away_ = count + premerged_ - merged_draw_calls_;
    entries_ = entries;
    resident_count_ = residentEntries;
    shape_texels_ = shapeTexels + static_cast<u32>(traffic_.size()) * traffic::TRAFFIC_TEXELS;
}

std::span<const Entity> DrawList::runEntities(u32 index) const {
    if (index >= run_first_.size()) return {};
    const u32 first = run_first_[index];
    const u32 end = index + 1 < run_first_.size() ? run_first_[index + 1]
                                                  : static_cast<u32>(run_entities_.size());
    return {run_entities_.data() + first, end - first};
}

bool DrawList::readsRecords(const DrawCommand& d) {
    return d.hasPersistentGeometry() && d.instance_count != 0;
}

bool DrawList::joinsRun(const DrawCommand& p, const DrawCommand& c) {
    // A mesh drawn through its records, with nothing of its own that lives in a block but its records and its light: a pose, shapes
    // and a mirror each are a block per draw. In one call the draws are still drawn in order, so blended ones may share one too.
    const auto runnable = [](const DrawCommand& d) {
        return d.hasPersistentGeometry() && d.instance_count != 0 && d.instance_buffer == BufferHandle::Invalid && d.gpu_slot == 0
            && d.layout_id == LayoutId::MeshInstance && d.skin_count == 0 && d.morph_index == 0 && d.planar_index == 0
            && d.clip_index == 0;
    };
    if (!runnable(p) || !runnable(c)) return false;
    // One call reads one record texture.
    if ((p.resident != 0) != (c.resident != 0)) return false;
    // Everything the draw binds or sets, the same: the pipeline's every input, its textures, its material, its dynamic state.
    return p.vertex_buffer == c.vertex_buffer && p.index_buffer == c.index_buffer && p.vertex_layout == c.vertex_layout
        && p.shader_id == c.shader_id && p.depth_shader_id == c.depth_shader_id && p.surface_shader_id == c.surface_shader_id
        && p.material_id == c.material_id
        && p.blend_mode == c.blend_mode && p.depth_test == c.depth_test && p.depth_write == c.depth_write && p.cull == c.cull
        && p.depth_bias == c.depth_bias && p.topology == c.topology && p.stage == c.stage && p.state_flags == c.state_flags
        && (!(p.state_flags & CMD_STATE_SCISSOR) || p.scissor == c.scissor) && p.stencil_ref == c.stencil_ref
        && p.texture_count == c.texture_count && std::equal(p.texture_ids, p.texture_ids + p.texture_count, c.texture_ids);
}

void DrawList::recordProbes(DrawCommand& cmd, u32 firstInstance, const DrawCommand& source) {
    if (source.instance_count == 0 || firstInstance >= PROBE_MAX_INSTANCES) return;
    if (cmd.probe_base == 0) {
        cmd.probe_base = static_cast<u32>(probe_slots_.size()) + 1u;
        // The first probe can arrive after unlit instances have already joined this draw.
        probe_slots_.resize(probe_slots_.size() + firstInstance, 0u);
    }
    const u32 count = std::min(source.instance_count, PROBE_MAX_INSTANCES - firstInstance);
    if (!source.probe_each) {
        probe_slots_.insert(probe_slots_.end(), count, source.probe_index);
        return;
    }
    for (u32 i = 0; i < count; ++i) probe_slots_.push_back(source.probe_index + i);
}

u32 DrawList::keepResidentEntries(ResidentRecords& records) {
    const u32 bytes = static_cast<u32>(resident_entries_.size() * sizeof(glm::vec4));
    const bool same = records.holds(resident_entries_at_) && resident_entries_.size() == resident_entries_kept_.size()
        && std::memcmp(resident_entries_.data(), resident_entries_kept_.data(), bytes) == 0;
    if (!same) {
        resident_entries_at_ = records.take(resident_entries_.data(), bytes);
        resident_entries_kept_ = resident_entries_;
    }
    return resident_entries_at_->first * MESH_INSTANCE_TEXELS;
}

void DrawList::writeEntries(TransientBufferPool& pool, u32 entries, u32 residentEntries, u32 shapeTexels) {
    run_length_.assign(merged_draw_calls_, 1u);
    entry_texel_.assign(merged_draw_calls_, 0u);
    resident_entries_.clear();
    if (entries + residentEntries == 0) return;
    glm::vec4* texels = nullptr;
    u32 first = 0;
    if (entries != 0) {
        // Whole records, so the records written after these still start on one.
        const u32 bytes = (entries + shapeTexels) * 16u;
        const u32 padded = (bytes + MESH_INSTANCE_STRIDE - 1) / MESH_INSTANCE_STRIDE * MESH_INSTANCE_STRIDE;
        u32 offset = 0;
        auto* records = pool.allocMeshRecords(padded, offset);
        std::memset(records + bytes, 0, padded - bytes);
        texels = reinterpret_cast<glm::vec4*>(records);
        first = offset / 16u;
    }
    // What the draws of traffic say, first: several draws may say the same.
    if (entries != 0 && !traffic_.empty()) {
        std::memcpy(texels + entries, traffic_.data(), traffic_.size() * sizeof(traffic::TrafficConstants));
    }
    u32 entry = 0, shapes = entries + static_cast<u32>(traffic_.size()) * traffic::TRAFFIC_TEXELS;
    // Discover runs in draw order as we write the entries. A run shares a probe
    // block, so the entry needs the number of instances preceding it in that run.
    const bool multi = pool.device().supportsMultiDraw();
    u32 head = 0, instances = 0;
    bool lit = false;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const DrawCommand& cmd = commands_[i];
        if (!readsRecords(cmd)) continue;
        const bool cmdLit = cmd.probe_base != 0;
        if (multi && i > 0 && run_length_[head] < MULTI_DRAW_MAX && joinsRun(commands_[i - 1], cmd)
            && !((lit || cmdLit) && instances + cmd.instance_count > PROBE_MAX_INSTANCES)) {
            ++run_length_[head];
            run_length_[i] = 0;
            lit = lit || cmdLit;
        } else {
            head = i;
            instances = 0;
            lit = cmdLit;
        }
        const glm::vec4 said(static_cast<f32>(cmd.vertex_byte_offset / MESH_INSTANCE_STRIDE), static_cast<f32>(instances), 0, 0);
        instances += cmd.instance_count;
        if (cmd.resident != 0) {
            entry_texel_[i] = static_cast<u32>(resident_entries_.size());
            resident_entries_.push_back(said);
            continue;
        }
        entry_texel_[i] = first + entry;
        glm::vec4& e = texels[entry++];
        e = said;
        if (cmd.traffic_index > 0) {
            e.w = static_cast<f32>(first + entries + (cmd.traffic_index - 1) * traffic::TRAFFIC_TEXELS);
        }
        if (cmd.morph_index > 0) {
            const MorphConstants& shaped = morph_shapes_[cmd.morph_index - 1];
            const u32 live = static_cast<u32>(shaped.info.x);
            e.z = static_cast<f32>(first + shapes);
            texels[shapes] = shaped.info;
            std::memcpy(&texels[shapes + 1], shaped.shape, live * sizeof(glm::vec4));
            shapes += 1u + live;
        }
    }
    if (residentEntries == 0) return;
    const u32 at = keepResidentEntries(*pool.resident());
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (commands_[i].resident != 0) entry_texel_[i] += at;
    }
}

void DrawList::stageBlocks(const PerDrawBlockSet& blocks, bool drawRuns) {
    staged_.assign(merged_draw_calls_, StagedBlocks{});
    if (run_length_.size() != merged_draw_calls_) run_length_.assign(merged_draw_calls_, 1u);
    if (entry_texel_.size() != merged_draw_calls_) entry_texel_.assign(merged_draw_calls_, 0u);
    const auto stageEntry = [&](u32 i) {
        if (!blocks.instance || !readsRecords(commands_[i])) return;
        const InstanceConstants at{entry_texel_[i], {}};
        staged_[i].instance = blocks.instance->stage(&at, sizeof(at));
    };
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const auto& cmd = commands_[i];
        StagedBlocks& staged = staged_[i];
        const u32 length = run_length_[i];
        if (length == 0) continue;  // inside a run: its head staged for it
        if (length > 1) {
            // One probe block for the run, its draws' instances one after another as their entries count them.
            bool anyLit = false;
            u32 instances = 0;
            if (blocks.probe && !probe_slots_.empty()) {
                for (u32 k = 0; k < length; ++k) {
                    instances += commands_[i + k].instance_count;
                    anyLit = anyLit || commands_[i + k].probe_base != 0;
                }
            }
            if (anyLit) {
                probe_run_.assign(static_cast<size_t>(instances) * PROBE_TEXELS, glm::vec4(0.0f));
                u32 at = 0;
                for (u32 k = 0; k < length; ++k) {
                    const DrawCommand& member = commands_[i + k];
                    if (member.probe_base == 0) {
                        at += member.instance_count;
                        continue;
                    }
                    for (u32 n = 0; n < member.instance_count; ++n, ++at) {
                        const u32 index = probe_slots_[static_cast<size_t>(member.probe_base - 1u) + n];
                        if (index == 0) continue;
                        std::memcpy(&probe_run_[static_cast<size_t>(at) * PROBE_TEXELS], &probes_[index - 1], sizeof(ProbeConstants));
                    }
                }
                staged.probe = blocks.probe->stage(probe_run_.data(), static_cast<u32>(probe_run_.size() * sizeof(glm::vec4)));
            }
            // The head's entry starts the run; gl_DrawID counts through the rest. Drawn one by one instead (a capture records draw by
            // draw), each member names its own entry and reads the run's probe block, which its entry's place in it refers to.
            stageEntry(i);
            if (!drawRuns) {
                for (u32 k = 1; k < length; ++k) {
                    stageEntry(i + k);
                    staged_[i + k].probe = staged.probe;
                }
            }
            continue;
        }

        if (blocks.planar && cmd.planar_index > 0) {
            staged.planar = blocks.planar->stage(&planar_[cmd.planar_index - 1], sizeof(PlanarConstants));
        }
        if (blocks.clip && cmd.clip_index > 0 && cmd.clip_index <= clips_.size()) {
            staged.clip = blocks.clip->stage(&clips_[cmd.clip_index - 1], sizeof(ClipConstants));
        }
        // The pose, for a draw that has one — in a range of this draw's own. A
        // block shared between two draws of one pass is read by both with what
        // the last wrote, which is a room of characters in one pose.
        if (cmd.skin_count > 0 && blocks.skin) {
            staged.skin = blocks.skin->stage(skin_matrices_.data() + cmd.skin_offset,
                                             cmd.skin_count * static_cast<u32>(sizeof(glm::mat4)));
        }

        // Probe irradiance is referenced by run in the frame texture, so merged draws share one block; unlit runs read
        // the zero block.
        if (blocks.probe && cmd.probe_base != 0) {
            // Every instance of this run, in the order it draws them, capped at
            // what the block holds — a longer run carries no irradiance at all,
            // so its tail reads zeroes and takes the environment.
            const u32 runs = std::min(cmd.instance_count, PROBE_MAX_INSTANCES);
            probe_run_.assign(static_cast<size_t>(runs) * PROBE_TEXELS, glm::vec4(0.0f));
            for (u32 n = 0; n < runs; ++n) {
                const u32 index = probe_slots_[static_cast<size_t>(cmd.probe_base - 1u) + n];
                if (index == 0) continue;
                std::memcpy(&probe_run_[static_cast<size_t>(n) * PROBE_TEXELS],
                            &probes_[index - 1], sizeof(ProbeConstants));
            }
            staged.probe = blocks.probe->stage(
                probe_run_.data(), static_cast<u32>(probe_run_.size() * sizeof(glm::vec4)));
        }

        // Where this draw's entry is: its records, and its shapes when it has any (see InstanceConstants.hpp).
        stageEntry(i);
    }
    for (PerDrawBlocks* pool : {blocks.skin, blocks.probe, blocks.instance, blocks.planar, blocks.clip}) {
        if (pool) pool->upload();
    }
}

bool DrawList::anyNeedsScenePicture(const MaterialStore& materials) const {
    if (!materials.hasLayoutUse(MaterialStore::LayoutUse::ScenePicture)) return false;
    for (usize i = 0; i < commands_.size(); ++i) {
        if (commands_[i].material_id != 0 && materials.needsScenePicture(commands_[i].material_id)) return true;
    }
    return false;
}

bool DrawList::anyUsesSceneColor(const MaterialStore& materials) const {
    if (!materials.hasLayoutUse(MaterialStore::LayoutUse::SceneColor)) return false;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (commands_[i].material_id != 0 && materials.usesSceneColor(commands_[i].material_id)) return true;
    }
    return false;
}

bool DrawList::anyUsesScreenColor(const MaterialStore& materials) const {
    if (!materials.hasLayoutUse(MaterialStore::LayoutUse::ScreenColor)) return false;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (commands_[i].material_id != 0 && materials.usesScreenColor(commands_[i].material_id)) return true;
    }
    return false;
}

/// Whether a draw is in a stage sorted back to front and drawn over what is there, as against the opaque scene: what a blend mode on an opaque draw (a lit material whose
/// alpha is 1) cannot say, and what decides which side of the water a draw is drawn on.
static bool isBlendedStage(RenderStage stage) {
    return stage == RenderStage::Transparent || stage == RenderStage::Overlay;
}

bool DrawList::anyBlendedWithoutSceneColor(const MaterialStore& materials) const {
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const auto& cmd = commands_[i];
        if (!isBlendedStage(cmd.stage)) continue;
        if (defer_screen_color_ && materials.usesScreenColor(cmd.material_id)) continue;
        if (!materials.usesSceneColor(cmd.material_id)) return true;
    }
    return false;
}

/// A draw the prepass takes in: opaque and depth-writing, with a program of its own for it, and nothing that changes where it lands (a stencil).
static bool takesPartInPrepass(const DrawCommand& cmd) {
    return cmd.depth_shader_id != 0 && cmd.depth_test && cmd.depth_write && stencilModeOf(cmd.state_flags) == GfxStencilMode::Off;
}

u32 DrawList::depthPrepassDraws() const {
    u32 n = 0;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (takesPartInPrepass(commands_[i])) ++n;
    }
    return n;
}

static bool usesAlphaToCoverage(const DrawCommand& cmd, const MaterialStore& materials) {
    return cmd.blend_mode == BlendMode::None && materials.alphaIsCoverage(cmd.material_id);
}

static std::pair<bool, bool> colorOutputTransforms(const DrawCommand& cmd) {
    return {cmd.blend_mode == BlendMode::Multiply || cmd.blend_mode == BlendMode::Screen,
            cmd.clip_index != 0 && cmd.material_id != 0};
}

bool DrawList::prepareSampleCoverage(GfxDevice& device, const MaterialStore& materials, bool allowMask,
                                     bool surfacePass, bool requireColorCheckpoint) {
    explicit_sample_coverage_ = false;
    const bool available = allowMask && device.supportsProgrammableSampleMask();
    const auto ready = [&](u32 program) {
        const u32 masked = materials.sampleCoverageProgram(program);
        return masked != program && device.programReady(ShaderHandle{masked});
    };
    bool needsMask = false;
    bool allReady = true;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const auto& cmd = commands_[i];
        if (!usesAlphaToCoverage(cmd, materials)) continue;
        if (!available || cmd.clip_index != 0) return false;
        needsMask = true;
        // Match the same surviving samples in both depth and colour. While a
        // variant compiles, the entire view still uses the hardware masks.
        allReady = ready(cmd.shader_id) && allReady;
        if (takesPartInPrepass(cmd)) allReady = ready(cmd.depth_shader_id) && allReady;
        if (surfacePass && cmd.surface_shader_id != 0 && cmd.depth_test
            && stencilModeOf(cmd.state_flags) == GfxStencilMode::Off) {
            allReady = ready(cmd.surface_shader_id) && allReady;
        }
    }
    if (needsMask && allReady && requireColorCheckpoint) {
        // The backup must receive every opaque colour write. Check the same
        // programs the pass will select, including newly linked cut-out variants.
        for (u32 i = 0; i < merged_draw_calls_; ++i) {
            const auto& cmd = commands_[i];
            if (isBlendedStage(cmd.stage) || materials.usesSceneColor(cmd.material_id) ||
                (defer_screen_color_ && materials.usesScreenColor(cmd.material_id))) continue;
            const auto [premultiply, softClip] = colorOutputTransforms(cmd);
            u32 program = materials.outputProgram(cmd.shader_id, premultiply, softClip);
            if (usesAlphaToCoverage(cmd, materials)) program = materials.sampleCoverageProgram(program);
            if (!device.programReady(ShaderHandle{program}) ||
                !device.programWritesColorCheckpoint(ShaderHandle{program})) return false;
        }
    }
    explicit_sample_coverage_ = needsMask && allReady;
    return allReady;
}

bool DrawList::anyUsesSceneDepth(const MaterialStore& materials) const {
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        if (commands_[i].material_id != 0 && materials.usesSceneDepth(commands_[i].material_id)) return true;
    }
    return false;
}

bool DrawList::anyUsesSurfaceDepth(const MaterialStore& materials) const {
    if (!materials.hasLayoutUse(MaterialStore::LayoutUse::SurfaceDepth)) return false;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const auto& cmd = commands_[i];
        if (cmd.surface_shader_id != 0 && cmd.depth_test && stencilModeOf(cmd.state_flags) == GfxStencilMode::Off
            && materials.usesSurfaceDepth(cmd.material_id)) return true;
    }
    return false;
}

/// How a GLSL program is told to take a height fog on this draw (u_esHeightFog, read in ShaderParser's fog epilogues), or 0 where its blend
/// has no fogged form: 5 the sky, else what it covers (FogCovers) from 1.
static f32 heightFogDraw(const DrawCommand& cmd) {
    if (cmd.layout_id == LayoutId::Sky) return 5.0f;
    const auto covers = fogCoversOf(cmd.blend_mode);
    return covers ? 1.0f + static_cast<f32>(*covers) : 0.0f;
}

bool DrawList::supportsSceneDistanceFog(GfxDevice& device, const MaterialStore& materials, bool height) const {
    if (height) {
        for (u32 i = 0; i < merged_draw_calls_; ++i) {
            const DrawCommand& cmd = commands_[i];
            const ShaderHandle program{cmd.shader_id};
            if (heightFogDraw(cmd) == 0.0f || cmd.clip_index != 0 || stencilModeOf(cmd.state_flags) != GfxStencilMode::Off
                || !device.programReady(program)
                || (!materials.programDrawsHeightFog(cmd.shader_id) && device.getUniformLocation(program, "u_esHeightFog") < 0)) return false;
        }
        return merged_draw_calls_ > 0;
    }
    bool hasDepthWriter = false;
    for (u32 i = 0; i < merged_draw_calls_; ++i) {
        const DrawCommand& cmd = commands_[i];
        if (!cmd.depth_test) continue;
        if (!cmd.depth_write && cmd.blend_mode != BlendMode::None) continue;
        // The early fog path shades the surface owning both colour and depth.
        if (!cmd.depth_write || cmd.blend_mode != BlendMode::None || cmd.clip_index != 0
            || stencilModeOf(cmd.state_flags) != GfxStencilMode::Off) return false;
        const ShaderHandle program{cmd.shader_id};
        if (!device.programReady(program) || device.getUniformLocation(program, "u_esFogDepthWriter") < 0) return false;
        hasDepthWriter = true;
    }
    return hasDepthWriter;
}

void DrawList::useSceneDepthPrograms(const std::unordered_map<u32, u32>& programs) {
    for (auto& cmd : commands_) {
        if (!cmd.depth_test) continue;
        cmd.shader_id = programs.at(cmd.shader_id);
        if (cmd.surface_shader_id != 0) cmd.surface_shader_id = programs.at(cmd.surface_shader_id);
        if (cmd.depth_shader_id != 0) cmd.depth_shader_id = programs.at(cmd.depth_shader_id);
    }
}

void DrawList::execute(GfxDevice& device, TransientBufferPool& buffers,
                       MaterialStore& materials, u32 white_texture_id,
                       FrameCapture* capture, const PerDrawBlockSet& blocks, Phase phase, DrawPass pass) {
    const bool prepass = pass == DrawPass::DepthPrepass;
    const bool afterPrepass = pass == DrawPass::ColorAfterPrepass;
    const bool surfaceDepth = pass == DrawPass::SurfaceDepth;
    PipelineDesc lastDesc{};
    PipelineHandle lastHandle = PipelineHandle::Invalid;
    PipelineHandle boundPipeline = PipelineHandle::Invalid;
    ShaderHandle readyProgram = ShaderHandle::Invalid;
    u32 sampled = 0;
    const std::string* lastRun = nullptr;
    skipped_for_program_ = 0;
    const bool skipUnready = device.skipPendingPrograms();
    // The draws of this phase read the scene's colour and compose it under themselves.
    const bool composes = phase == Phase::SceneColorOnly;

    // Once for the pass, not once per draw: every resident mesh reads the same texture, or the one of what is kept between
    // frames. Rebound each pass because growing either mints a new handle.
    TextureHandle recordsBound = TextureHandle::Invalid;
    const auto bindRecords = [&](TextureHandle records) {
        if (records == TextureHandle::Invalid || records == recordsBound) return;
        device.bindTexture(MESH_INSTANCE_TEXTURE_UNIT, records);
        recordsBound = records;
    };
    bindRecords(buffers.instanceTexture());

    // The colour pass after a prepass is the same list the prepass staged the per-draw blocks for. Runs where the device draws them
    // as one call, and not while a capture records or replays draw by draw.
    const bool replaying = capture && capture->isReplaying();
    const bool capturing = capture && (capture->isCapturing() || replaying);
    const bool drawRuns = device.supportsMultiDraw() && !capturing;
    if (!afterPrepass) stageBlocks(blocks, drawRuns);
    if (run_length_.size() != merged_draw_calls_) run_length_.assign(merged_draw_calls_, 1u);
    u32 runCalls = 0;
    // Bind each optional zero block on the first draw and whenever a populated
    // range gives the binding back. A later execute starts with unknown bindings.
    u32 zeroBlocksBound = 0;
    const auto bindOptional = [&](PerDrawBlocks* pool, u32 slot, PerDrawBlocks::Range range) {
        if (!pool) return;
        const u32 bit = 1u << slot;
        if (range.usesZeroBlock()) {
            if (zeroBlocksBound & bit) return;
            zeroBlocksBound |= bit;
        } else {
            zeroBlocksBound &= ~bit;
        }
        pool->bind(slot, range);
    };

    for (u32 i = 0, next = 0; i < merged_draw_calls_; i = next) {
        // A run is taken or passed over whole: its draws agree on everything a pass or a phase asks of them. Drawn one by one, a
        // run's members are draws of their own, each with its own entry staged.
        const u32 runLength = drawRuns ? std::max(run_length_[i], 1u) : 1u;
        next = i + runLength;
        const auto& cmd = commands_[i];
        const StagedBlocks& staged = staged_[i];
        if (cmd.gpu_slot != 0 && gpu_arguments_ == BufferHandle::Invalid) continue;
        if (prepass && !takesPartInPrepass(cmd)) continue;
        if (surfaceDepth && (cmd.surface_shader_id == 0 || !cmd.depth_test
            || stencilModeOf(cmd.state_flags) != GfxStencilMode::Off || !materials.usesSurfaceDepth(cmd.material_id))) continue;
        if (!surfaceDepth && (defer_screen_color_ || phase == Phase::ScreenColorOnly)) {
            const bool screen = cmd.material_id != 0 && materials.usesScreenColor(cmd.material_id);
            if (screen != (phase == Phase::ScreenColorOnly)) continue;
        }
        if (phase != Phase::All && phase != Phase::ScreenColorOnly) {
            const bool refracts = cmd.material_id != 0 && materials.usesSceneColor(cmd.material_id);
            const bool blended = isBlendedStage(cmd.stage);
            bool drawn = false;
            switch (phase) {
                case Phase::WithoutSceneColor: drawn = !refracts; break;
                case Phase::SceneColorOnly: drawn = refracts; break;
                case Phase::OpaqueOnly: drawn = !refracts && !blended; break;
                case Phase::BlendedOnly: drawn = !refracts && blended; break;
                case Phase::All: drawn = true; break;
                case Phase::ScreenColorOnly: drawn = true; break;
            }
            if (!drawn) continue;
        }

        if (shader_run_sink_) {
            const std::string& run = materials.shaderLabel(cmd.material_id);
            if (&run != lastRun && (!lastRun || run != *lastRun)) {
                shader_run_sink_(run.c_str());
                zeroBlocksBound = 0;
                boundPipeline = PipelineHandle::Invalid;
                readyProgram = ShaderHandle::Invalid;
            }
            lastRun = &run;
        }

        const GfxStencilMode stencil = stencilModeOf(cmd.state_flags);

        // Resolve the immutable pipeline. Depth/cull come from the command (resolved from
        // its material, or the 2D defaults: depth_write on with the test off). createPipeline
        // caches; a one-entry memo skips the lookup for identical consecutive (sorted) commands.
        PipelineDesc desc{};
        desc.program = ShaderHandle{cmd.shader_id};
        desc.vertexLayout = cmd.hasPersistentGeometry()
            ? cmd.vertex_layout
            : buffers.layoutHandle(cmd.layout_id);
        desc.blend = cmd.blend_mode;
        // Multiply and Screen take the source's colour as it is, which is right only for a premultiplied one: from the engine's
        // straight-alpha shaders a clear white texel would whiten what is behind it. Their programs' premultiplying twin draws it.
        // A material's own shader under a soft UI mask is drawn by its twin that fades as the batch shader does.
        const auto [premultiply, softClip] = colorOutputTransforms(cmd);
        if (premultiply || softClip) {
            // Resolving a variant can seed sampler uniforms as it links.
            boundPipeline = PipelineHandle::Invalid;
            readyProgram = ShaderHandle::Invalid;
            desc.program = ShaderHandle{materials.outputProgram(cmd.shader_id, premultiply, softClip)};
        }
        // Opaque is a blend mode, so "additive, blending off" cannot be expressed and sorting needs nothing new.
        desc.blendEnabled = cmd.blend_mode != BlendMode::None;
        desc.layerAlpha = layer_alpha_ && desc.blendEnabled;
        desc.depthTest = cmd.depth_test;
        desc.depthWrite = cmd.depth_write && (blended_depth_writes_ || !isBlendedStage(cmd.stage));
        desc.stencil = stencil;
        desc.cullEnabled = cmd.cull != 0;
        desc.cullFront = cmd.cull == 2;
        desc.depthBias = cmd.depth_bias;
        desc.topology = cmd.topology;
        const bool coverageSource = usesAlphaToCoverage(cmd, materials);
        const bool explicitCoverage = coverageSource && explicit_sample_coverage_ && !replaying;
        desc.alphaToCoverage = coverageSource && !explicitCoverage;
        // Only what replaces what was behind it records a surface (a blended normal is no one's), except a
        // draw that composes the scene behind it (water, refracting glass): it IS the pixel, so it owns its
        // record, written unblended where the device can say so per target.
        desc.gbuffer = gbuffer_pass_ && materials.programWritesGBuffer(cmd.shader_id)
                    && (!desc.blendEnabled || (composes && device.supportsUnblendedSurfaceTarget()));
        desc.albedo = desc.gbuffer && materials.programWritesAlbedo(cmd.shader_id);
        if (prepass) {
            // Depth alone: the draw's depth program, unblended, no colour to either attachment. A cut-out keeps the alpha-to-coverage the colour pass draws with.
            desc.program = ShaderHandle{cmd.depth_shader_id};
            desc.blend = BlendMode::None;
            desc.blendEnabled = false;
            desc.gbuffer = false;
            desc.albedo = false;
            desc.colorWrite = false;
            // The first color draw at this depth claims it with its ordinary strict test.
            // Subsequent coplanar fragments then fail as they would without the prepass.
            desc.depthPrepass = true;
        }
        if (surfaceDepth) {
            desc.program = ShaderHandle{cmd.surface_shader_id};
            desc.blend = BlendMode::None;
            desc.blendEnabled = false;
            desc.layerAlpha = false;
            desc.depthWrite = true;
            desc.surfaceOverlay = true;
            desc.gbuffer = true;
            desc.albedo = materials.programWritesAlbedo(cmd.surface_shader_id);
        }
        if (explicitCoverage) {
            desc.program = ShaderHandle{materials.sampleCoverageProgram(static_cast<u32>(desc.program))};
        }

        // Drawn with a pipeline: readied, bound, its resources set, the draw issued. False where its program is still compiling.
        const auto drawWith = [&](const PipelineDesc& pipe) -> bool {
            // A program still compiling in the background: this draw waits for a later frame instead of making this one wait for it.
            if (skipUnready && pipe.program != ShaderHandle::Invalid && pipe.program != readyProgram) {
                // Successful readiness is stable here. A pending program may finish
                // before the next draw, and finishing can run a shader-link callback.
                boundPipeline = PipelineHandle::Invalid;
                if (!device.programReady(pipe.program)) {
                    ++skipped_for_program_;
                    return false;
                }
                readyProgram = pipe.program;
            }

            if (lastHandle == PipelineHandle::Invalid || !(pipe == lastDesc)) {
                lastHandle = device.createPipeline(pipe);
                lastDesc = pipe;
            }
            if (boundPipeline == PipelineHandle::Invalid || boundPipeline != lastHandle) {
                device.setPipeline(lastHandle);
                if (scene_distance_fog_ && pipe.colorWrite && !pipe.surfaceOverlay) {
                    const i32 slot = device.getUniformLocation(pipe.program, scene_height_fog_ ? "u_esHeightFog" : "u_esFogDepthWriter");
                    if (slot >= 0) {
                        const bool depthWriter = pipe.depthTest && pipe.depthWrite && !pipe.blendEnabled
                            && pipe.stencil != GfxStencilMode::Write;
                        device.setUniform1f(slot, scene_height_fog_ ? heightFogDraw(cmd) : depthWriter ? 1.0f : 0.0f);
                    }
                }
                // Draw resources and dynamic state below do not change the program or its sampler uniforms.
                sampled = device.boundSamplerUnits();
                boundPipeline = lastHandle;
            }

            if (cmd.skin_count > 0 && blocks.skin) {
                blocks.skin->bind(SKIN_CONSTANTS_BINDING, staged.skin);
            }
            bindOptional(blocks.probe, PROBE_CONSTANTS_BINDING, staged.probe);
            bindOptional(blocks.planar, PLANAR_CONSTANTS_BINDING, staged.planar);
            bindOptional(blocks.clip, CLIP_CONSTANTS_BINDING, staged.clip);

            // Dynamic per-draw state (sorted+merged draws already group these coarsely).
            if (cmd.state_flags & CMD_STATE_SCISSOR) {
                device.setScissorTest(true);
                device.setScissor(cmd.scissor.x, cmd.scissor.y, cmd.scissor.w, cmd.scissor.h);
            } else {
                device.setScissorTest(false);
            }
            if (stencil != GfxStencilMode::Off) {
                device.setStencilReference(cmd.stencil_ref);
            }
            // A draw that samples binds every unit its shader declares, not only the ones it reads: an untouched unit holds what the last draw
            // put there, in any pass, the prepass too (a vertex hook reads textures). The fill is a STABLE white, so unused units cost no rebind.
            if (cmd.texture_count > 0) {
                constexpr u32 batchUnits = (1u << MAX_CMD_TEXTURE_SLOTS) - 1u;
                for (u32 units = sampled & batchUnits; units != 0; units &= units - 1) {
                    const u32 slot = static_cast<u32>(std::countr_zero(units));
                    const u32 tex = slot < cmd.texture_count && cmd.texture_ids[slot] != 0 ? cmd.texture_ids[slot] : white_texture_id;
                    device.bindTexture(slot, TextureHandle{tex});
                }
            }

            // Material UBO and textures, bound after the draw's units since large materials borrow units below the base.
            if (cmd.material_id != 0) {
                materials.bindForDraw(cmd.material_id, sampled);
            }

            if (cmd.hasPersistentGeometry()) {
                // Geometry the GPU already holds: instanced when it is a mesh placed by records, plain when it is a run of quads a plugin keeps
                // between frames (a tilemap's chunk strip), which has no records and draws once.
                if (blocks.instance && cmd.instance_count != 0) {
                    blocks.instance->bind(INSTANCE_CONSTANTS_BINDING, staged.instance);
                }
                if (cmd.instance_count != 0) bindRecords(cmd.resident != 0 ? buffers.resident()->texture() : buffers.instanceTexture());
                device.setVertexBuffer(0, cmd.vertex_buffer, 0);
                device.setIndexBuffer(cmd.index_buffer);
                const u32 firstIndexByte = static_cast<u32>(static_cast<uintptr_t>(cmd.index_offset) * sizeof(u32));
                if (runLength > 1) {
                    run_counts_.resize(runLength);
                    run_offsets_.resize(runLength);
                    run_instances_.resize(runLength);
                    for (u32 k = 0; k < runLength; ++k) {
                        const DrawCommand& member = commands_[i + k];
                        run_counts_[k] = member.index_count;
                        run_offsets_[k] = static_cast<u32>(static_cast<uintptr_t>(member.index_offset) * sizeof(u32));
                        run_instances_[k] = member.instance_count;
                    }
                    device.drawElementsInstancedMulti(GfxDataType::UnsignedInt, run_counts_.data(), run_offsets_.data(),
                                                      run_instances_.data(), runLength);
                    ++runCalls;
                } else if (cmd.gpu_slot != 0) {
                    device.drawElementsInstancedIndirect(GfxDataType::UnsignedInt, gpu_arguments_, gpu_slots_[cmd.gpu_slot - 1].arguments);
                } else if (cmd.instance_count != 0) {
                    device.drawElementsInstanced(cmd.index_count, GfxDataType::UnsignedInt, firstIndexByte, cmd.instance_count);
                } else {
                    device.drawElements(cmd.index_count, GfxDataType::UnsignedInt, firstIndexByte);
                }
            } else if (cmd.instance_count > 0) {
                // Instanced: static geometry (index_count indices from offset 0) drawn
                // instance_count times, instance attributes rebased at vertex_byte_offset.
                if (cmd.instance_buffer != BufferHandle::Invalid) {
                    buffers.bindInstanceBuffer(cmd.layout_id, cmd.instance_buffer);
                } else {
                    buffers.bindInstanceLayout(cmd.layout_id, cmd.vertex_byte_offset);
                }
                device.drawElementsInstanced(cmd.index_count, GfxDataType::UnsignedInt, 0, cmd.instance_count);
            } else {
                buffers.bindLayout(cmd.layout_id);
                device.drawElements(
                    cmd.index_count,
                    GfxDataType::UnsignedInt,
                    static_cast<u32>(static_cast<uintptr_t>(cmd.index_offset) * sizeof(u32)));
            }
            return true;
        };
        if (!drawWith(desc)) continue;
        // The surface pass's draw: the same geometry again with the program that writes its surface into the G-buffer and nothing lit,
        // landing on the depth the colour draw just wrote. What the colour draw replaced records a surface (a blended normal is no one's),
        // and so does a draw that composes the scene behind it (water, refracting glass): it IS the pixel. Not a stencilled draw.
        if (!prepass && !surfaceDepth && gbuffer_pass_ && cmd.surface_shader_id != 0 && cmd.depth_test && stencil == GfxStencilMode::Off
            && (!desc.blendEnabled || composes)) {
            PipelineDesc surface = desc;
            surface.program = ShaderHandle{explicitCoverage
                ? materials.sampleCoverageProgram(cmd.surface_shader_id) : cmd.surface_shader_id};
            surface.blend = BlendMode::None;
            surface.blendEnabled = false;
            surface.layerAlpha = false;
            surface.depthWrite = false;
            surface.depthPrepass = false;
            surface.surfaceOverlay = true;
            surface.colorWrite = true;
            surface.gbuffer = true;
            surface.albedo = materials.programWritesAlbedo(cmd.surface_shader_id);
            drawWith(surface);
        }

        if (capture && !prepass) {
            if (capture->isReplaying()) {
                if (capture->stepReplay()) break;
            } else if (capture->isCapturing()) {
                for (u32 k = 0; k < runLength; ++k) capture->record(commands_[i + k], runEntities(i + k));
            }
        }
    }
    if (runCalls > 0) FrameProfiler::get().counter("render.multiDraw.calls", runCalls);
}

u64 DrawList::contentHashOfRecords(u64 h, TransientBufferPool& pool, bool& trusted, std::optional<u64> gpuContent) const {
    const auto mix = [&h](u64 v) { h = hash::combine(h, v); };
    const auto words = [&h](const void* data, usize bytes) { h = hash::combineWords(h, data, bytes); };
    mix(commands_.size());
    if (gpuContent && !gpu_draws_.empty()) mix(*gpuContent);
    for (const DrawCommand& c : commands_) {
        // What contentHash mixes, less where the records lie (the offset, and the sort key, which says no more than the state
        // mixed here and the depth the records hold): commands are in the order they draw.
        mix((static_cast<u64>(c.index_offset) << 32) | c.index_count);
        mix(c.vertex_count);
        mix((static_cast<u64>(c.shader_id) << 32) | c.material_id);
        mix((static_cast<u64>(c.instance_count) << 32) | c.instance_stride);
        mix((static_cast<u64>(static_cast<u32>(c.vertex_buffer)) << 32) | static_cast<u32>(c.index_buffer));
        mix((static_cast<u64>(static_cast<u32>(c.vertex_layout)) << 32) | static_cast<u32>(c.instance_buffer));
        mix((static_cast<u64>(c.skin_offset) << 32) | c.skin_count);
        mix((static_cast<u64>(c.morph_index) << 32) | static_cast<u32>(c.layout_id));
        mix((static_cast<u64>(static_cast<u16>(c.depth_bias)) << 32) | (static_cast<u64>(c.cull) << 24)
            | (static_cast<u64>(c.depth_test) << 16) | (static_cast<u64>(c.depth_write) << 8)
            | static_cast<u64>(c.blend_mode) | (static_cast<u64>(c.topology) << 40));
        mix(c.texture_count);
        for (u32 t = 0; t < c.texture_count && t < MAX_CMD_TEXTURE_SLOTS; ++t) mix(c.texture_ids[t]);
        if (c.gpu_slot != 0) {
            // A kernel's choice, which nothing here can read: what it chooses by, and which of the choices this draw holds.
            if (!gpuContent) trusted = false;
            for (u32 slot = c.gpu_slot - 1; slot != kNoGpuSlot; slot = nextGpuSlot(slot)) mix(slot);
            continue;
        }
        // The records themselves.
        if (c.resident != 0) {
            mix(c.resident);
            continue;
        }
        if (c.traffic_index != 0) {
            mix(trafficHash(c));
            continue;
        }
        if (c.instance_buffer != BufferHandle::Invalid || c.instance_stride == 0 || c.instance_count == 0) {
            trusted = false;
            continue;
        }
        const usize bytes = static_cast<usize>(c.instance_count) * c.instance_stride;
        if (static_cast<usize>(c.vertex_byte_offset) + bytes > pool.vertexBytesUsed(c.layout_id)) {
            trusted = false;
            continue;
        }
        words(std::as_const(pool).vertexData(c.layout_id) + c.vertex_byte_offset, bytes);
    }
    mix(skin_matrices_.size());
    if (!skin_matrices_.empty()) words(skin_matrices_.data(), skin_matrices_.size() * sizeof(glm::mat4));
    mix(morph_shapes_.size());
    if (!morph_shapes_.empty()) words(morph_shapes_.data(), morph_shapes_.size() * sizeof(MorphConstants));
    return h;
}

u64 DrawList::trafficHash(const DrawCommand& c) const {
    const u64 at = hash::combine(traffic_content_[c.traffic_index - 1], c.vertex_byte_offset);
    return hash::combineWords(at, &traffic_[c.traffic_index - 1], sizeof(traffic::TrafficConstants));
}

u64 DrawList::instanceHash(const TransientBufferPool& pool) const {
    u64 sum = 0;
    for (const DrawCommand& c : commands_) {
        u64 state = hash::combine((static_cast<u64>(c.shader_id) << 32) | c.material_id,
                                  (static_cast<u64>(c.index_offset) << 32) | c.index_count);
        state = hash::combine(state, (static_cast<u64>(static_cast<u32>(c.vertex_buffer)) << 32) | static_cast<u32>(c.index_buffer));
        state = hash::combine(state, (static_cast<u64>(static_cast<u16>(c.depth_bias)) << 32) | c.cull);
        state = hash::combine(state, c.texture_count != 0 ? c.texture_ids[0] : 0u);
        if (c.skin_count != 0 && c.skin_offset + c.skin_count <= skin_matrices_.size()) {
            state = hash::combineWords(state, skin_matrices_.data() + c.skin_offset, c.skin_count * sizeof(glm::mat4));
        }
        if (c.traffic_index != 0) state = hash::combine(state, trafficHash(c));
        const usize bytes = c.traffic_index != 0 ? 0 : static_cast<usize>(c.instance_count) * c.instance_stride;
        const u8* records = nullptr;
        if (c.resident != 0) records = pool.resident()->record(c.vertex_byte_offset / MESH_INSTANCE_STRIDE);
        else if (bytes != 0 && c.vertex_byte_offset + bytes <= pool.vertexBytesUsed(c.layout_id)) {
            records = pool.vertexData(c.layout_id) + c.vertex_byte_offset;
        }
        for (u32 i = 0; i < std::max(c.instance_count, 1u); ++i) {
            const u64 one = records ? hash::combineWords(state, records + static_cast<usize>(i) * c.instance_stride, c.instance_stride) : state;
            // Spread before it is added, so that two near ones do not cancel.
            sum += (one ^ (one >> 29)) * 0xbf58476d1ce4e5b9ull;
        }
    }
    return sum;
}

u64 DrawList::contentHash(u64 h) const {
    const auto mix = [&h](u64 v) { h = hash::combine(h, v); };
    mix(commands_.size());
    for (const DrawCommand& c : commands_) {
        mix(c.sort_key);
        mix((static_cast<u64>(c.index_offset) << 32) | c.index_count);
        mix((static_cast<u64>(c.vertex_byte_offset) << 32) | c.vertex_count);
        if (c.resident != 0) mix(c.resident);
        if (c.traffic_index != 0) mix(trafficHash(c));
        mix((static_cast<u64>(c.shader_id) << 32) | c.material_id);
        mix((static_cast<u64>(c.instance_count) << 32) | c.instance_stride);
        mix((static_cast<u64>(static_cast<u32>(c.vertex_buffer)) << 32) | static_cast<u32>(c.index_buffer));
        mix((static_cast<u64>(static_cast<u32>(c.vertex_layout)) << 32) | static_cast<u32>(c.instance_buffer));
        mix((static_cast<u64>(c.skin_offset) << 32) | c.skin_count);
        mix((static_cast<u64>(c.morph_index) << 32) | static_cast<u32>(c.layout_id));
        mix((static_cast<u64>(static_cast<u16>(c.depth_bias)) << 32) | (static_cast<u64>(c.cull) << 24)
            | (static_cast<u64>(c.depth_test) << 16) | (static_cast<u64>(c.depth_write) << 8)
            | static_cast<u64>(c.blend_mode) | (static_cast<u64>(c.topology) << 40));
        mix(c.texture_count);
        for (u32 t = 0; t < c.texture_count && t < MAX_CMD_TEXTURE_SLOTS; ++t) mix(c.texture_ids[t]);
    }
    const auto words = [&h](const void* data, usize bytes) { h = hash::combineWords(h, data, bytes); };
    mix(skin_matrices_.size());
    if (!skin_matrices_.empty()) words(skin_matrices_.data(), skin_matrices_.size() * sizeof(glm::mat4));
    mix(morph_shapes_.size());
    if (!morph_shapes_.empty()) words(morph_shapes_.data(), morph_shapes_.size() * sizeof(MorphConstants));
    return h;
}

}  // namespace esengine
