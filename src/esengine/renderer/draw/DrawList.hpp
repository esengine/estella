// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "../../core/Types.hpp"
#include "./DrawCommand.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../rhi/ResidentRecords.hpp"
#include "../rhi/TransientBufferPool.hpp"
#include "../frame/FrameCapture.hpp"
#include "../store/MorphConstants.hpp"
#include "../../traffic/TrafficLayout.hpp"
#include "../store/ProbeConstants.hpp"
#include "../store/InstanceConstants.hpp"
#include "../store/ClipConstants.hpp"
#include "../rhi/PerDrawBlocks.hpp"
#include "../../math/Math.hpp"

#include <algorithm>
#include <functional>
#include <optional>
#include <string>
#include <utility>
#include <unordered_map>
#include <span>
#include <vector>

namespace esengine {

class MaterialStore;

class DrawList {
public:
    void clear();
    void push(const DrawCommand& cmd);
    /**
     * @brief Pushes one command that draws several entities' geometry, laid side by side in submission order, as the merge
     *        would have joined their own commands: it counts as @p members' commands, merged.
     * @details For a caller that knows its draws would merge (the same key, consecutive, nothing between them) and so need not
     *          push each. The members are what a captured frame lists for the draw.
     */
    void pushRun(DrawCommand cmd, std::span<const Entity> members);
    /** @brief Keeps records its commands name (DrawCommand::resident) for as long as the list holds those commands. */
    void hold(ResidentRecords::Lease records) { held_.push_back(std::move(records)); }
    /** @brief The entities a command pushed by pushRun stands for (none for a command of one entity). */
    std::span<const Entity> runMembersOf(const DrawCommand& cmd) const {
        if (cmd.members_at == ~0u) return {};
        return {run_members_.data() + cmd.members_at, cmd.entity_count};
    }
    /** @brief The draws pushed so far this frame, in the order they came: what a caller that keeps its own may copy out. */
    const DrawCommand& commandAt(u32 index) const { return commands_[index]; }

    // Sorts, then coalesces contiguous compatible commands — combining up to 8 textures
    // into one multi-texture batch and stamping each command's per-vertex sampler slot
    // (hence the pool, whose staging it rewrites; call before upload()).
    void finalize(TransientBufferPool& pool) {
        merge(pool);
        settle({this, 1}, pool);
    }
    /**
     * @brief finalize() in its two halves, for lists that share a pool: each is merged once it is collected, while its records are the
     *        pool's last, and all of them are settled together after.
     * @details Settling says where the records a kernel writes lie, and a pool has one place for those, past all that is staged.
     */
    void merge(TransientBufferPool& pool);
    static void settle(std::span<DrawList> lists, TransientBufferPool& pool);

    template <typename Remap>
    void remapPrograms(Remap&& remap) {
        for (auto& command : commands_) command.shader_id = remap(command.shader_id);
    }

    /// After finalize(), returns the range of submitted keys, including draws inside merged batches.
    /// Two lists can draw in sequence when the first range ends before the second begins.
    bool finalizedSortKeyRange(u64& lo, u64& hi) const {
        if (commands_.empty()) return false;
        lo = keys_in_order_ ? sorted_keys_.front() : sorted_keys_[sort_order_.front()];
        hi = keys_in_order_ ? sorted_keys_.back() : sorted_keys_[sort_order_.back()];
        return true;
    }

    /// What the frame has set on @p other for how it sorts and draws - the sort masks, the second
    /// output, the screen colour and layer modes, the shader-run sink - set here too: a second list the frame draws with.
    void copySettingsFrom(const DrawList& other) {
        shader_run_sink_ = other.shader_run_sink_;
        defer_screen_color_ = other.defer_screen_color_;
        blended_depth_writes_ = other.blended_depth_writes_;
        layer_alpha_ = other.layer_alpha_;
        layerless_visible_ = other.layerless_visible_;
        gbuffer_pass_ = other.gbuffer_pass_;
        ysort_mask_ = other.ysort_mask_;
        tree_mask_ = other.tree_mask_;
        depth_mask_ = other.depth_mask_;
        culling_mask_ = other.culling_mask_;
    }

    /// The pass this list is about to execute into carries a second colour attachment, so the draws
    /// whose shaders write it say so in their pipelines. Set for the scene pass and cleared after:
    /// the same list is executed into other targets, which have no second output to take.
    void setGBufferPass(bool on) { gbuffer_pass_ = on; }

    // Each command binds an immutable pipeline; scissor, stencil ref and textures are dynamic. white_texture_id fills
    // unused slots stably for bind caching. Phase selects draws that need the scene copy.
    enum class Phase : u8 { All, WithoutSceneColor, SceneColorOnly, OpaqueOnly, BlendedOnly, ScreenColorOnly };
    /// What a run of the list is for. A depth prepass draws the opaque surfaces that have a depth program, into the depth buffer alone; the colour
    /// pass that follows (`ColorAfterPrepass`) draws those same surfaces where their depth is equal to what is there, so a pixel is shaded once, for
    /// the surface that is in front of it.
    enum class DrawPass : u8 { Color, DepthPrepass, ColorAfterPrepass, SurfaceDepth };
    void execute(GfxDevice& device, TransientBufferPool& buffers,
                 MaterialStore& materials, u32 white_texture_id = 0,
                 FrameCapture* capture = nullptr,
                 const PerDrawBlockSet& blocks = {}, Phase phase = Phase::All, DrawPass pass = DrawPass::Color);

    /// Told, while a list executes, which shader the draws that follow use (and with nullptr that they are over): what lets a profiler time
    /// the scene a shader at a time. Empty costs nothing; a sink is installed only while someone is measuring.
    void setShaderRunSink(std::function<void(const char*)> sink) { shader_run_sink_ = std::move(sink); }

    /// How many merged draws the last execute left out because their program was not ready (GfxDevice::setSkipPendingPrograms).
    u32 skippedForProgram() const { return skipped_for_program_; }

    /// How many of the merged draws take part in a depth prepass; 0 means a prepass has nothing to draw.
    u32 depthPrepassDraws() const;

    /// Whether any merged draw reads the picture behind it.
    bool anyUsesSceneColor(const MaterialStore& materials) const;
    bool anyUsesScreenColor(const MaterialStore& materials) const;
    void setDeferScreenColor(bool defer) { defer_screen_color_ = defer; }
    /// Whether the blended stages' draws write the depth they ask to. Off while they are drawn under a surface that reads the picture
    /// (water, glass) to be drawn again over it: a draw that wrote its depth the first time failed its own depth test the second, and
    /// a translucent mesh with an unblended material vanished from any scene with water in it.
    void setBlendedDepthWrites(bool on) { blended_depth_writes_ = on; }
    void setLayerAlpha(bool layer) { layer_alpha_ = layer; }
    void setSceneDistanceFog(bool enabled, bool height = false) { scene_distance_fog_ = enabled; scene_height_fog_ = height; }
    /// Whether every draw can fog itself, so the full-screen pass is not needed. A @p height fog also takes blended draws and the sky.
    bool supportsSceneDistanceFog(GfxDevice& device, const MaterialStore& materials, bool height = false) const;
    void setLayerlessVisible(bool visible) { layerless_visible_ = visible; }
    bool layerlessVisible() const { return layerless_visible_; }
    /** @brief Whether a draw is of a material that does not work without a picture of the scene (MaterialStore::needsScenePicture). */
    bool anyNeedsScenePicture(const MaterialStore& materials) const;
    /// Whether the list holds a blended draw that does not refract: what has to be ordered against a refracting surface by where it is, not by when it was drawn.
    bool anyBlendedWithoutSceneColor(const MaterialStore& materials) const;
    /// Whether any merged draw reads the distance to the opaque scene behind it.
    bool anyUsesSceneDepth(const MaterialStore& materials) const;
    bool anyUsesSurfaceDepth(const MaterialStore& materials) const;
    bool prepareSampleCoverage(GfxDevice& device, const MaterialStore& materials, bool allowMask, bool surfacePass,
                               bool requireColorCheckpoint = false);

    /** Append one draw's bone matrices; returns where they start. Frame-scoped,
     *  like the vertex pool: a command references an offset, not a copy. */
    u32 addSkinMatrices(const glm::mat4* matrices, u32 count);
    const glm::mat4* skinMatrices() const { return skin_matrices_.data(); }

    /** Append one draw's shapes; returns 1 + where they sit, so that 0 stays
     *  available for "this draw is in the shape it was authored in". */
    u32 addMorphShapes(const MorphConstants& shapes);
    /**
     * @brief What a draw of things on their way along paths says of all of them, for BatchDrawKey::trafficIndex.
     * @param content  Names what their table holds now (TexelMirror::revision): two lists that say the same draw the same picture.
     */
    u32 addTraffic(const traffic::TrafficConstants& said, u64 content);

    /** Append one draw's indirect light; returns 1 + where it sits, so that 0
     *  stays available for "no volume holds this draw". */
    u32 addProbe(const ProbeConstants& probe);
    /** addProbe for instances side by side, one each; returns 1 + where the first sits (DrawCommand::probe_each). */
    u32 addProbes(std::span<const ProbeConstants> probes);

    static constexpr u32 kNoGpuSlot = ~0u;
    /** @brief A slot for a draw a compute kernel fills: its command's gpu_slot is 1 + this, and its instance_count the most it can draw. */
    u32 addGpuInstances() {
        gpu_slots_.emplace_back();
        return static_cast<u32>(gpu_slots_.size()) - 1u;
    }
    /** @brief One merged draw of the finalized list that a kernel fills: its command, and the first of the slots joined in it. */
    struct GpuDraw {
        u32 command = 0;
        u32 firstSlot = 0;
    };
    /** @brief The draws a kernel fills, in the order their arguments lie in the buffer setGpuArguments names. */
    std::span<const GpuDraw> gpuDraws() const { return gpu_draws_; }
    /** @brief The slot whose instances follow @p slot's in their merged draw, or kNoGpuSlot. */
    u32 nextGpuSlot(u32 slot) const { return gpu_slots_[slot].next; }
    /** @brief The buffer the kernel left the draws' arguments in, five words each. Without one those draws are left out. */
    void setGpuArguments(BufferHandle arguments) { gpu_arguments_ = arguments; }

    u32 addPlanar(const PlanarConstants& value) { planar_.push_back(value); return static_cast<u32>(planar_.size()); }

    /** A soft clip for this frame; returns 1 + where it sits. The same clip again answers the same place, so draws under one mask still merge. */
    u32 addClip(const ClipConstants& value) {
        for (usize i = clips_.size(); i-- > 0;) if (clips_[i] == value) return static_cast<u32>(i + 1);
        clips_.push_back(value);
        return static_cast<u32>(clips_.size());
    }

    u32 commandCount() const { return static_cast<u32>(commands_.size()); }
    /** Entities by original submission type, independent of a merged run's head. */
    u32 sourceEntityCount(RenderType type) const {
        const auto index = static_cast<u32>(type);
        return index < entity_counts_.size() ? entity_counts_[index] : 0;
    }
    u32 mergedDrawCallCount() const { return merged_draw_calls_; }
    /** How many of the last finalize's draws started for @p reason. */
    u32 breakCount(BatchBreak reason) const { return breaks_[static_cast<u32>(reason)]; }
    /** How many submitted commands the last finalize folded into another. */
    u32 mergedAwayCount() const { return merged_away_; }
    /** The entities merged draw @p index was made from, in draw order. */
    std::span<const Entity> runEntities(u32 index) const;


    const DrawCommand* commands() const { return commands_.data(); }
    void useSceneDepthPrograms(const std::unordered_map<u32, u32>& programs);

    /**
     * @brief A hash of what the list draws: each command's program, geometry, state and ranges, and the bone matrices and
     *        shapes it carries. Folded into @p seed.
     *
     * @details Not the bytes of the instance records, which live in the pool (hash those beside it), and not what a material
     *          or a texture holds. Two lists with the same hash over the same pool draw the same pixels; read after finalize().
     */
    u64 contentHash(u64 seed) const;

    /**
     * @brief contentHash by instance record contents instead of positions, for lists sharing a pool.
     * @param trusted Cleared when something cannot be hashed.
     * @param gpuContent What the draws a kernel fills will hold, as one number (PlacementSchedule::contentOf); without it they cannot be.
     */
    u64 contentHashOfRecords(u64 seed, TransientBufferPool& pool, bool& trusted, std::optional<u64> gpuContent = {}) const;

    /**
     * @brief What the list draws, instance by instance, whatever order and draws they are gathered in: a mesh drawn from a block
     *        kept between frames counts as it does drawn alone. Reads every record, so for a check and not for a frame.
     */
    u64 instanceHash(const TransientBufferPool& pool) const;
    const DrawCommand& command(u32 index) const { return commands_[index]; }

    // Bit i set ⇒ layer i (0..31) sorts by world Y within the layer (top-down
    // occlusion) instead of material/depth. Lives here so pushBatchDraw — the one
    // key-building site — consults it for every render path uniformly.
    void setYSortMask(u32 mask) { ysort_mask_ = mask; }
    u32 ySortMask() const { return ysort_mask_; }

    // Layers in this mask paint in tree order (preorder hierarchy), as authoring tools stack nodes.
    void setTreeMask(u32 mask) { tree_mask_ = mask; }
    u32 treeMask() const { return tree_mask_; }
    std::vector<u32>& treeSequence() { return tree_sequence_; }
    u32 treeSequenceOf(Entity entity) const {
        const u32 index = entity.index();
        return index < tree_sequence_.size() ? tree_sequence_[index] : 0u;
    }

    // Bit i set ⇒ layer i resolves its contents by real depth: opaque draws write
    // the depth buffer and sort front-to-back, blended ones test against it without
    // writing and stay in painter's order. This is the 2.5D opt-in.
    void setDepthMask(u32 mask) { depth_mask_ = mask; }
    u32 depthMask() const { return depth_mask_; }

    /** @brief Whether these draws need a depth buffer: a depth layer or a self-declared opaque draw. */
    bool needsDepth() const { return depth_mask_ != 0 || depth_required_; }

    // Bit i set ⇒ the camera being rendered draws layer i. A camera property, not a
    // scene one, so it is set per camera (RenderFrame::begin clears the list each time).
    void setCullingMask(u32 mask) { culling_mask_ = mask; }
    u32 cullingMask() const { return culling_mask_; }

    /** @brief Whether a draw belonging to @p layerBit survives this camera's mask.
     *         Bit 0 means "no layer" (outside 0..31) and is visible to every camera. */
    bool layerVisible(u32 layerBit) const {
        return layerBit == 0 ? layerless_visible_ : (culling_mask_ & layerBit) != 0;
    }

    /** @brief The mask bit of a sorting layer, or 0 when it has none (outside 0..31). */
    static u32 layerBit(i32 layer) {
        return (layer < 0 || layer >= 32) ? 0u : (1u << layer);
    }

    /** @brief How one sorting layer resolves the draws inside it. */
    enum class LayerOrder : u8 { Painter, YSort, Depth, Tree };

    /**
     * @brief A layer's order from the y-sort and depth masks; y-sort wins when both are set. Layers outside 0..31 are
     * painter-ordered.
     */
    LayerOrder layerOrder(i32 layer) const {
        if (layer < 0 || layer >= 32) return LayerOrder::Painter;
        const u32 bit = 1u << layer;
        if (ysort_mask_ & bit) return LayerOrder::YSort;
        // Tree order is a stated painter's order and depth is a measured one; a layer saying both has asked for the stated one.
        if (tree_mask_ & bit) return LayerOrder::Tree;
        if (depth_mask_ & bit) return LayerOrder::Depth;
        return LayerOrder::Painter;
    }

    /** @brief The sorting identity a SortingGroup imposes on one of its members. */
    struct GroupIdentity {
        /// What the whole group presents outward — the key's top two fields.
        i32 layer = 0;
        i32 order = 0;
        /// Set when an INNER group stands between this draw and the outer one: the inner
        /// group is one block inside the outer, so every draw under it shares the inner
        /// group's order and stops separating by its own.
        bool blockOrder = false;
        i32 block = 0;
    };

    /** @brief Resolved once per collect, by the one walk that knows the hierarchy —
     *         the draw path only reads it, exactly as it reads ClipState. */
    void setSortingGroup(u32 entity, const GroupIdentity& identity) {
        group_identities_[entity] = identity;
    }
    void clearSortingGroups() { group_identities_.clear(); }

    /** @brief The group @p entity belongs to, or null when it sorts on its own. */
    const GroupIdentity* sortingGroupOf(u32 entity) const {
        if (group_identities_.empty()) return nullptr;
        auto it = group_identities_.find(entity);
        return it != group_identities_.end() ? &it->second : nullptr;
    }

    /** @brief Where a draw sits in the frame's order, once any group has had its say. */
    struct SortIdentity {
        i32 layer = 0;
        i32 order = 0;
        bool operator<(const SortIdentity& o) const {
            return layer != o.layer ? layer < o.layer : order < o.order;
        }
        bool operator<=(const SortIdentity& o) const { return !(o < *this); }
    };

    /** @brief The one answer to "where does this draw sit". Asked by the draw path when it
     *         builds a key, and by anything that must reason about that order BEFORE the
     *         keys exist — a second implementation is a second order. */
    SortIdentity sortIdentity(u32 entity, i32 ownLayer, i32 ownOrder) const {
        return sortIdentityFromGroup(sortingGroupOf(entity), ownLayer, ownOrder);
    }

    static SortIdentity sortIdentityFromGroup(const GroupIdentity* group, i32 ownLayer, i32 ownOrder) {
        if (group) return {group->layer, group->order};
        return {ownLayer, ownOrder};
    }

private:
    std::function<void(const char*)> shader_run_sink_;
    u32 skipped_for_program_ = 0;
    bool defer_screen_color_ = false;
    bool blended_depth_writes_ = true;
    bool layer_alpha_ = false;
    bool scene_distance_fog_ = false;
    bool scene_height_fog_ = false;
    bool explicit_sample_coverage_ = false;
    bool layerless_visible_ = true;

    std::vector<DrawCommand> commands_;
    std::array<u32, static_cast<u32>(RenderType::Trail) + 1> entity_counts_{};
    /// Every skinned draw's bone matrices for this frame, indexed by skin_offset.
    std::vector<glm::mat4> skin_matrices_;
    std::vector<MorphConstants> morph_shapes_;
    std::vector<traffic::TrafficConstants> traffic_;
    /// What the tables of traffic_ held when it was added.
    std::vector<u64> traffic_content_;
    std::vector<ProbeConstants> probes_;
    std::vector<PlanarConstants> planar_;
    std::vector<ClipConstants> clips_;
    /// One slot per instance in a draw with probe lighting, in draw order and
    /// capped at what the uniform block can hold. Unlit draws own no slots.
    std::vector<u32> probe_slots_;
    /// Every merged draw's source entities, one contiguous run per draw
    /// starting at run_first_[draw]: a run only ever grows at the list's end.
    std::vector<Entity> run_entities_;
    std::vector<u32> run_first_;
    /// The entities of commands pushed as runs (pushRun), each run's starting at its command's members_at.
    std::vector<Entity> run_members_;
    struct GpuSlot {
        /// The slot after this one in the merged draw, and, on the draw's first slot, the last one joined.
        u32 next = kNoGpuSlot;
        u32 last = kNoGpuSlot;
        /// On a draw's first slot: where in gpu_arguments_ its arguments are, in bytes.
        u32 arguments = 0;
    };
    std::vector<GpuSlot> gpu_slots_;
    std::vector<GpuDraw> gpu_draws_;
    BufferHandle gpu_arguments_ = BufferHandle::Invalid;
    /// Commands that runs stand for beyond their one: counted as merged away.
    u32 premerged_ = 0;
    /// One draw's run of coefficients, rebuilt per draw — reused so a frame of
    /// merged draws does not allocate per draw.
    std::vector<glm::vec4> probe_run_;
    /// Each merged draw's per-draw blocks, staged for the pass before it draws.
    struct StagedBlocks {
        PerDrawBlocks::Range skin, probe, instance, planar, clip;
    };
    std::vector<StagedBlocks> staged_;
    /// Per merged draw: how many draws the run it heads holds (drawn as one call where the device can), 0 for a draw inside a run.
    std::vector<u32> run_length_;
    /// Per merged draw: the texel of the record texture its entry is (see InstanceConstants.hpp), 0 for a draw that reads no records.
    std::vector<u32> entry_texel_;
    std::vector<u32> run_counts_, run_offsets_, run_instances_;
    /// What the commands name among the kept records.
    std::vector<ResidentRecords::Lease> held_;
    /// The entries of the draws that read kept records, which have to be in the same texture, and the ones lying there now.
    std::vector<glm::vec4> resident_entries_, resident_entries_kept_;
    ResidentRecords::Lease resident_entries_at_;
    /** Whether @p next can be drawn in the same call as @p prev: everything but its geometry's range and its records the same. */
    static bool joinsRun(const DrawCommand& prev, const DrawCommand& next);
    /// Joins @p source's instances onto @p head's draw, both a kernel's to fill.
    void joinGpuSlots(const DrawCommand& head, const DrawCommand& source);
    /// Finds the merged draws a kernel fills; returns how many records they need set aside.
    u32 gatherGpuDraws();
    /// What the merged draws need beside their records, in the texture those are in: an entry a draw, and the shapes some of them have.
    u32 entries_ = 0, resident_count_ = 0, shape_texels_ = 0;
    /** Draws what the commands name among the kept records from copies in the pool. */
    void copyResident(TransientBufferPool& pool);
    /** What a draw of traffic draws: which items, of what table contents, at what time. */
    u64 trafficHash(const DrawCommand& cmd) const;
    /** Whether @p cmd is placed by records, and so reads an entry. */
    static bool readsRecords(const DrawCommand& cmd);
    void recordProbes(DrawCommand& cmd, u32 firstInstance, const DrawCommand& source);
    /** The runs, then every record-reading draw's entry and every morphed one's shapes, into the texture its records are in. */
    void writeEntries(TransientBufferPool& pool, u32 entries, u32 residentEntries, u32 shapeTexels);
    /** The first texel of resident_entries_ in the kept records' texture: where they were last time if they say the same. */
    u32 keepResidentEntries(ResidentRecords& records);
    void stageBlocks(const PerDrawBlockSet& blocks, bool drawRuns);
    /// The sorted order of the last finalize and the keys, in emit order, it was sorted from. The order is a function of the keys alone (ties break on
    /// emit index), and in 2D the key holds no position, so a frame of moving sprites has the keys of the frame before it.
    std::vector<u32> sort_order_;
    std::vector<u32> sort_scratch_;
    std::vector<u64> sorted_keys_;
    bool keys_in_order_ = true;
    std::vector<DrawCommand> sorted_scratch_;  // reused across frames to avoid a
                                               // per-frame heap alloc in finalize()
    std::vector<DrawCommand> stencil_commands_scratch_;
    std::vector<DrawCommand> stencil_stack_scratch_;
    std::vector<u32> stencil_level_first_;
    bool ui_stencil_required_ = false;
    bool gbuffer_pass_ = false;
    u32 merged_draw_calls_ = 0;
    u32 merged_away_ = 0;
    u32 breaks_[static_cast<u32>(BatchBreak::Count)] = {};
    /// Members of a SortingGroup, by entity id — empty in the common frame.
    std::unordered_map<u32, GroupIdentity> group_identities_;
    u32 ysort_mask_ = 0;
    u32 tree_mask_ = 0;
    std::vector<u32> tree_sequence_;
    u32 depth_mask_ = 0;
    /// Any command pushed this collect that tests or writes depth — see needsDepth.
    bool depth_required_ = false;
    u32 culling_mask_ = 0xFFFFFFFFu;  // every layer, until a camera says otherwise
};

}  // namespace esengine
