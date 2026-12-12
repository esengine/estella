// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrame.hpp
 * @brief   Frame resources and the shared scene rendering contract.
 */
#pragma once

#include "SkinCache.hpp"
#include "../../core/Types.hpp"
#include "../draw/RenderItem.hpp"
#include "../rhi/RenderTarget.hpp"
#include "./RenderContext.hpp"
#include "./PlanarReflectionCamera.hpp"
#include "../store/PlanarConstants.hpp"
#include "../store/ClipConstants.hpp"
#include "../store/LightConstants.hpp"
#include "../store/ShadowAtlas.hpp"
#include "../store/ShadowPlan.hpp"
#include "../store/LightPlan.hpp"
#include "../graph/TargetPool.hpp"
#include "../graph/RenderGraph.hpp"
#include "../RenderTypePlugin.hpp"
#include "../lod/LodWorlds.hpp"
#ifdef ES_ENABLE_POSTPROCESS
#include "./PostProcessPipeline.hpp"
#endif
#include "./FrameCapture.hpp"
#include "../rhi/GfxDevice.hpp"
#include "../rhi/Texture.hpp"
#include "../rhi/TransientBufferPool.hpp"
#include "../draw/DrawList.hpp"
#include "../draw/RetainedText.hpp"
#include "../draw/ClipState.hpp"
#include "../draw/SpriteMaskRange.hpp"
#include "../../ecs/Registry.hpp"
#include "../../ecs/RegistryStoreSelection.hpp"
#include "../../resource/ResourceManager.hpp"

#include <glm/glm.hpp>
#include <array>
#include <span>
#include <unordered_map>
#include <vector>
#include <string>
#include <memory>
#include <optional>
#include <unordered_map>
#include <unordered_set>

namespace esengine::tilemap { class TilemapWorlds; }

namespace esengine {

class GpuParticleWorlds;

namespace ecs { struct Light; struct UIRenderData; }
class ImmediateDraw;

/// The one shadow texture every map a frame renders shares. One size for every
/// scene: coverage adapts to the camera instead, so texel density is a property of
/// how far a light was asked to reach rather than of a knob nobody can calibrate.
inline constexpr u32 kShadowAtlasSize = 2048;
/// The unit the atlas is handed out in. A cascade takes a 2x2 block of them; the
/// texel snap and the depth bias are derived from the tile that comes back, not
/// from this, so a smaller tile is a smaller answer rather than a wrong one.
inline constexpr u32 kShadowCellSize = 512;
inline constexpr u32 kShadowCascadeCells = 2;

/**
 * @brief The shape a light's map has to cover — the one thing a shadow pass differs by.
 * @details A box of the world for a sun, one cone for a spot, and for a point light six
 *          cones at right angles, because a point lights every direction and no single
 *          projection covers that. Each face is a tile like any other, so the atlas, the
 *          collect, the vertex stage and the depth packing are shared by all three.
 */
enum class ShadowShape : u8 { Box, Cone, Cube };

enum class BatchVariant : u8 { Plain, Lit, AlphaClip, PremultipliedColor, DisplayOutput, Count };

class RenderFrame {
public:
    struct Stats {
        u32 draw_calls = 0;
        /// Every draw the GPU was asked for in the frame, every pass included; `draw_calls` is the scene's and the overlay's lists only.
        u32 gpu_draws = 0;
        /// Scene draws left out of the frame because a program they use was still compiling in the background.
        u32 waiting_for_program = 0;
        u32 triangles = 0;
        u32 sprites = 0;
        u32 skeletal = 0;
        u32 meshes = 0;
        u32 text = 0;
        u32 particles = 0;
        u32 shapes = 0;
        u32 culled = 0;
        /// Of `culled`, how many an occluder refused rather than the frustum.
        u32 occluded = 0;
        /// Loop lights the lit quads did not have to work out (RenderCollectContext::lightsSpared).
        u32 lightsSpared = 0;
        f32 gpu_time_ms = -1.0f; // -1 when the timer is unavailable
    };

    RenderFrame(GfxDevice& device, RenderContext& context,
                resource::ResourceManager& resource_manager);
    ~RenderFrame();

    RenderFrame(const RenderFrame&) = delete;
    RenderFrame& operator=(const RenderFrame&) = delete;

    void init(u32 width, u32 height);
    void shutdown();
    void resize(u32 width, u32 height);
    void setShadowBudget(u32 atlasSize, u32 cellSize, u32 cascades);
    void setShadowDistance(f32 distance);
    /**
     * The view this frame's shadows are planned for, when it is not each camera's own: the view both eyes of a headset share,
     * so the second eye finds the atlas the first drew (and a still head finds last frame's). Null goes back to each camera's
     * own view. Cleared by beginFrame.
     */
    void setShadowView(const glm::mat4* viewProjection);
    /**
     * Which view of the target the next cameras are, for what they remember between frames (a temporal pass's history, last
     * frame's camera, the motion of each object): a headset's two eyes draw into one target and must not blend into one
     * history. 0, the default, is the target's only view. Stays until set again.
     */
    void setTemporalView(u32 view) { temporal_view_ = view; }
    /// How many samples across a light source a soft 2D shadow is drawn with: the quality level's say on the penumbra's smoothness and cost.
    void setShadow2DSoftSamples(u32 samples);
    bool setQualityValue(const std::string& name, f32 value);
    /// Draws the opaque scene twice, depth alone first (see DrawList::DrawPass). Off unless asked: where a GPU already shades each pixel once
    /// (a tiled one), the second pass is geometry paid for twice. Enabling takes effect at the next scene collect.
    /// The horizon a sky that lights the scene draws (its up, and the heights toward a light between which the sun's disc sets), and how
    /// much it counts: a directional light below it is behind the ground, as the sky's own sun is, and goes out with it. Weight 0 off.
    void setSkyHorizon(const glm::vec3& up, f32 setsBelow, f32 risenAbove, f32 weight) {
        sky_horizon_ = glm::vec4(up, std::clamp(weight, 0.0f, 1.0f));
        sky_horizon_range_ = glm::vec2(setsBelow, std::max(risenAbove, setsBelow + 1e-6f));
    }
    void setDepthPrepass(bool on) {
        if (on && !depth_prepass_) replay_ready_ = false;
        depth_prepass_ = on;
    }
    /// Split scene GPU timings by shader when per-pass profiling is active.
    void setGpuDetail(bool on) { gpu_detail_ = on; }
    /** @brief Whether a mesh without lightmap UVs reads its probe volume per pixel (the grid through the frame's brick
     *         atlas) or per object (one value where it stands). Off holds no atlas at all: a weak GPU's quality level. */
    void setProbesPerPixel(bool on) { probes_per_pixel_ = on; }
    bool probesPerPixel() const { return probes_per_pixel_; }
    void setLodDistanceScale(f32 scale) { lod_distance_scale_ = scale > 0.0f ? scale : 1.0f; }
    f32 lodDistanceScale() const { return lod_distance_scale_; }
    void setOcclusionGridSize(u32 size) { occlusion_.setSize(size); }
    void setTargetPoolIdleBudget(u64 bytes) { target_pool_.setIdleByteBudget(bytes); }
    /**
     * @brief The environment the sky lights the scene with (the Sky Atmosphere's, worked out by the SDK as the sky changes), or an
     *        invalid handle for none. An Ambient light that names no environment of its own lights with it.
     */
    void setSkyEnvironment(resource::EnvironmentHandle environment) { sky_environment_ = environment; }
    void setLightingDirect(bool on);
    bool lightingDirect() const { return lighting_direct_; }
    void setPlanarQuality(f32 scale, u32 maxSize, f32 updatesPerSecond, bool capAuthored);
    /**
     * @brief Note that a view drew a mesh with texture @p texture (a resource handle) where it needs @p side texels across for a texel to
     *        be about a pixel. The largest asked since the last take is kept.
     */
    void wantTextureSide(u32 texture, f32 side) {
        if (texture == 0 || !(side > 0.0f)) return;
        f32& held = texture_wants_[texture];
        if (side > held) held = side;
    }
    /** @brief What each texture was asked for since the last take, as `handle:side` pairs joined by commas; the record starts again. */
    std::string takeTextureWants();
    /** @brief The pixel height of the view being collected: what a texel is held to. */
    f32 viewHeightPx() const { return static_cast<f32>(scene_viewport_.h > 0 ? scene_viewport_.h : height_); }

    /** @brief An impostor's pictures: the atlas texture and how many frames along its side. */
    struct ImpostorAtlas {
        u32 texture = 0;
        u32 frames = 0;
    };
    /** @brief Hand @p entity the atlas its Impostor draws from; a zero texture takes it away. */
    void setImpostorAtlas(Entity entity, u32 texture, u32 frames) {
        if (texture == 0 || frames < 2) { impostor_atlases_.erase(entity.raw); return; }
        impostor_atlases_[entity.raw] = {texture, frames};
    }
    const ImpostorAtlas* impostorAtlas(Entity entity) const {
        const auto it = impostor_atlases_.find(entity.raw);
        return it == impostor_atlases_.end() ? nullptr : &it->second;
    }
    u32 planarTextureFor(Entity entity) const {
        return entity == planar_receiver_ ? planar_texture_ : 0;
    }
    const PlanarConstants& planarConstants() const { return planar_constants_; }
    std::string planarStatus(u32 view, u32 entity) const;

    /** Geometry collected for this camera and drawn after its scene. */
    void setPresentedOverlayDraw(ImmediateDraw* draw) { presented_overlay_draw_ = draw; }
    /// The tilemap layer stores, whose layers that cast 2D shadows add their walls to the 2D shadow pass.
    void setTilemapWorlds(tilemap::TilemapWorlds* worlds) { tilemap_worlds_ = worlds; }

    /** @brief The frame's main-pass load-op: which attachments to clear, the color,
     *         and an optional region (w == 0 = full target — per-camera flows clear
     *         only their viewport on the shared default target). */
    struct PassClear {
        bool color = false;
        bool depth = false;
        glm::vec4 colorValue{0.0f, 0.0f, 0.0f, 1.0f};
        i32 x = 0, y = 0;
        u32 w = 0, h = 0;
        /// The pass writes DATA into its target (a mask, a baked texture): numbers stored as they are drawn, never
        /// captured, tone mapped or encoded by the post chain the frame's cameras use.
        bool data = false;
    };

    /**
     * @brief Opens the FRAME, once, before any of its cameras.
     *
     * @details begin()/end() bracket one CAMERA, so a decision that must hold
     *          steady across a frame cannot be made there. The scene's depth
     *          requirement is rolled forward and applied here
     *          (@ref applySceneDepthNeed), once, for every camera in the frame.
     */
    void beginFrame();
    void setPlanarTime(f32 seconds) { planar_elapsed_ = seconds; }
    /// The frame clock, in seconds: what a light's pulse is read at (LightPulse.hpp).
    void setElapsed(f32 seconds) { elapsed_ = seconds; }
    f32 elapsed() const { return elapsed_; }

    /**
     * @brief Closes the FRAME, once, after every camera and every overlay.
     *
     * @details The pair of beginFrame, and the only place a backend that borrows
     *          the swapchain image gives it back. Releasing it in end(), which
     *          runs per CAMERA, leaves the post stack and the overlay drawing
     *          into an image the surface has taken away.
     */
    void endFrame();

    void begin(const glm::mat4& view_projection, RenderTargetManager::Handle target = 0);
    void begin(const glm::mat4& view_projection, RenderTargetManager::Handle target,
               const PassClear& clear);
    /**
     * Opens a pass that draws the list the previous camera collected for a shared view (setCollectView), from another view:
     * the list, its staging and its clip rects are kept, and only what depends on the view is done again. A headset's
     * second eye. False, with nothing opened, when there is no such list; the caller then begins as usual.
     */
    bool beginReplay(const glm::mat4& view_projection, RenderTargetManager::Handle target, const PassClear& clear);
    /**
     * The view the next cameras' scene is culled and collected for, when it is not each one's own: one covering every eye of
     * a headset, so the first eye's collect is the second's too (beginReplay). Null goes back to each camera's own. Cleared
     * by beginFrame.
     */
    void setCollectView(const glm::mat4* viewProjection);
    void flush();
    void end();

    void processMasks(ecs::Registry& registry, i32 vpX, i32 vpY, i32 vpW, i32 vpH);
    /// Same, resolved through @p projection rather than the current camera's —
    /// a scissor rect is pixels, and which pixels a UI box covers is a question
    /// only the projection that draws it can answer.
    void processMasks(ecs::Registry& registry, const glm::mat4& projection,
                      i32 vpX, i32 vpY, i32 vpW, i32 vpH);

    // ---- The screen-space overlay -------------------------------------------
    //
    // One pass a frame, after every camera and after post. The frame's, not a
    // camera's: the projection comes from the layout domain.

    /** Keep the selected population's tables alive through submission and frame completion. */
    void setUIRenderData(Shared<const ecs::UIRenderData> data);
    /** @brief The screen's entities (UISystem::screenDomain), borrowed for the
     *         frame. Null partitions nothing — every collect is a world one. */
    void setScreenDomain(const std::unordered_set<u32>* domain) { screen_domain_ = domain; }
    /** @brief The layers of what a Canvas holds with no uiOrder, borrowed for the frame. @see ecs::UITreeOrder */
    void setUITreeLayers(const std::unordered_map<u32, i32>* layers) { ui_tree_layers_ = layers; }
    /** @brief The screen's root Canvases in drawing order and, by entity index, the root each screen entity draws under, borrowed
     *         from the UI system for the frame (ecs::UISystem::screenRoots / screenRootOf). Null: the overlay is one list. */
    void setScreenRoots(const std::vector<u32>* roots, const std::vector<u32>* rootByIndex) {
        screen_roots_ = roots;
        screen_root_by_index_ = rootByIndex;
    }

    /** @brief Opens the overlay: @p projection maps the layout domain onto the
     *         pixel rect @p vpX/@p vpY/@p vpW/@p vpH of the surface. */
    void beginScreenOverlay(const glm::mat4& projection, i32 vpX, i32 vpY, u32 vpW, u32 vpH);

    /** @brief Collects the screen's renderables. Between this and
     *         endScreenOverlay a host may submit its own screen geometry (the
     *         SDK's glyph quads), which lands in the same list. */
    void submitScreenOverlay(ecs::Registry& registry);

    /** @brief The retained labels drawn by the frame's own collects (the camera's world labels, the overlay's screen ones) rather
     *         than submitted by the host: a host turns it on when it stops calling renderer_retainedTextSubmit. */
    void setRetainedTextCollected(bool collected) { retained_text_collected_ = collected; }
    bool retainedTextCollected() const { return retained_text_collected_; }
    void setRetainedTextCollected(ecs::Registry& registry, bool collected) { retained_text_.select(registry)->collected = collected; }
    bool retainedTextCollected(const ecs::Registry& registry) const {
        const auto store = retained_text_.find(registry);
        return store ? store->collected.value_or(retained_text_collected_) : retained_text_collected_;
    }
    /** @brief Every retained label laid out for one domain into the open list, culled against @p projection (world, not rebased). */
    void submitRetainedText(ecs::Registry& registry, bool screen, const f32* projection, u32 onlyRoot = 0);

    /**
     * @brief Asked after beginScreenOverlay and the layers: true, and the host submits nothing and endScreenOverlay draws what the
     *        overlay holds. Held while no component of a screen-domain entity moved (stamps, journal), nor the inputs overlayInputs
     *        names, and @p hostStill. Under the change audit it always builds and counts a mismatch (render.overlay.stale).
     */
    bool keepScreenOverlay(ecs::Registry& registry, bool hostStill);

    void setScreenOverlayEffect(u32 material);
    void endScreenOverlay(RenderTargetManager::Handle target);

    /** @brief Draws the immediate geometry collected since the screen overlay over
     *         everything the frame shows, its UI included, in the pixel rect
     *         @p vpX/@p vpY/@p vpW/@p vpH, through the view-projection it was
     *         collected with: an editor's handles, which the scene and its UI
     *         must never cover. Nothing collected draws nothing. */
    void drawOverScreen(i32 vpX, i32 vpY, u32 vpW, u32 vpH, RenderTargetManager::Handle target);

    /** @brief Whether the overlay is open — what routes a host's submissions. */
    bool screenOverlayOpen() const { return overlay_active_; }

    void setEntityClipRect(u32 entity, i32 x, i32 y, i32 w, i32 h);
    /** @brief Fades @p entity's draws in from the edges of a soft mask (a UIMask with softness); cleared with the clip rects. */
    void setEntitySoftClip(u32 entity, const ClipConstants& soft);
    void clearAllClipRects();

    void setEntityStencilMask(u32 entity, i32 refValue, bool hierarchical = false);
    void setEntityStencilTest(u32 entity, i32 refValue, bool hierarchical = false);
    void clearAllStencilMasks();

    void submitTileQuad(
        const glm::vec2& position, const glm::vec2& size,
        const glm::vec2& uvOffset, const glm::vec2& uvScale,
        const glm::vec4& color, u32 textureId,
        Entity entity, i32 layer, f32 depth
    );

    /**
     * Submit a batch of pre-laid-out glyph quads from TS. Same vertex format as
     * submitSpineBatch (x,y,u,v,r,g,b,a per vertex), RenderType::Text, atlas page
     * = `textureId`.
     */
    void submitTextBatch(
        const f32* vertices, i32 vertexCount,
        const u16* indices, i32 indexCount,
        u32 textureId, const f32* transform16,
        Entity entity, i32 layer, f32 depth, TextGlyphMode mode, u32 cullBit = 0
    );

    /// The glyph quads of every label the text system laid out and handed over once, which the engine submits itself each frame.
    RetainedTextStore& retainedText(ecs::Registry& registry) { return *retained_text_.select(registry); }
    RetainedTextStore& retainedText() { return *retained_text_.legacy(); }

    /**
     * @brief One offscreen render's resources, correct only together.
     *
     * @details Loose, they were one slot: two previews in flight overwrote each
     *          other's target, readback and pixels. As an object, a caller with
     *          its own preview owns its own surface.
     */
    struct PreviewSurface {
        RenderTargetManager::Handle target = 0;
        ReadbackHandle readback = ReadbackHandle::Invalid;
        std::vector<u8> pixels;
        u32 width = 0;
        u32 height = 0;
        /// Draws the last picture left out because their program was still compiling (0: it is whole).
        u32 waiting = 0;
    };

    /**
     * @brief Skeletal geometry a caller holds until it renders, owning its bytes.
     *
     * @details A scene's batches go straight into the frame being built. A
     *          preview's cross the ABI, wait for a render call, and are replayed
     *          — so they cannot be spans into the caller's scratch. Owning the
     *          bytes is what lets `submit` return and the caller reuse its buffer.
     */
    struct PendingSkeletalBatch {
        std::vector<f32> vertices;
        std::vector<u16> indices;
        u32 textureId = 0;
        i32 blendMode = 0;
        bool premultipliedColor = false;
        glm::mat4 transform{1.0f};
        Entity entity{};
        i32 layer = 0;
        f32 depth = 0.0f;
        u32 materialId = 0;
    };

    /**
     * @brief Batch vertices posed by a skeletal runtime, drawn as one entity's geometry.
     * @details Serves every such runtime — Spine and DragonBones both arrive here — and
     *          links none of them: what crosses is x,y,u,v,r,g,b,a per vertex. @p materialId
     *          is the entity's material, resolved the way a Sprite's is (0 = the batch shader).
     *
     *          A skeleton a Canvas holds paints by its place in the tree, like the controls round
     *          it (unless its author named a layer), and one a SCREEN Canvas holds is drawn by the
     *          screen overlay and by no camera: each call lands only in the collect it belongs to.
     *          @p treeAlpha is the opacity the UI tree above it multiplies in, and @p cullBit its
     *          Canvas' layer bit, as text carries them (0 = drawn by every camera).
     */
    void submitSkeletalBatch(
        const f32* vertices, i32 vertexCount,
        const u16* indices, i32 indexCount,
        u32 textureId, i32 blendMode,
        const f32* transform16,
        Entity entity, i32 layer, f32 depth, u32 materialId = 0, bool premultipliedColor = false,
        f32 treeAlpha = 1.0f, u32 cullBit = 0
    );

    /** @brief Whether a Canvas holds @p entity with no uiOrder of its own (an emitter, a skeleton, a plain Sprite). */
    bool uiTreeHolds(Entity entity) const {
        return ui_tree_layers_ && ui_tree_layers_->count(entity.id()) != 0;
    }

    void setStage(RenderStage stage) { current_stage_ = stage; }
    RenderStage getStage() const { return current_stage_; }

#ifdef ES_ENABLE_POSTPROCESS
    PostProcessPipeline* postProcess() { return post_process_.get(); }
#endif
    /// Whether the open pass draws through the post chain: engaged, and not a data pass.
    bool postEngaged() const;
    RenderTargetManager& targetManager() { return target_manager_; }

    /**
     * @brief Draws material @p material through @p shader (a PostProcess-domain shader) into the rect (x, y, w, h) of render target
     *        @p target, before the next frame's scene: a surface baked into a texture, a material drawn to a render target.
     * @details The shader takes the material's values by name (MaterialStore::bindThrough), with @p a and @p b as its params
     *          `u_bakeA` and `u_bakeB`: what this one draw is of. A bake whose program is still compiling waits for it.
     * @return A ticket for materialBakeState.
     */
    u32 queueMaterialBake(u32 material, u32 shader, u32 target, u32 x, u32 y, u32 w, u32 h, const glm::vec4& a, const glm::vec4& b);
    /** @brief A bake's state: 0 waiting, 1 drawn, -1 not drawable (no target, shader or material, or no post-processing in this build). A
     *         drawn or failed ticket is forgotten once asked. */
    i32 materialBakeState(u32 ticket);
    bool hasQueuedMaterialBakes() const { return !material_bakes_.empty(); }
    void cancelMaterialBakesFor(u32 target);
    bool projectMaterialBake(u32 ticket, u32 material, u32 target, u32 instances);

    const Stats& stats() const { return stats_; }
    FrameCapture& frameCapture() { return frame_capture_; }

    /// Layers (bits 0..31) that sort by world Y within the layer — see DrawList::setYSortMask.
    void setYSortLayers(u32 mask) { draw_list_.setYSortMask(mask); }
    /// Layers (bits 0..31) that paint in hierarchy order within the layer — see DrawList::setTreeMask.
    void setTreeSortLayers(u32 mask) { draw_list_.setTreeMask(mask); }
    void setDepthLayers(u32 mask) {
        draw_list_.setDepthMask(mask);
        // Through the one applier: the mask is no longer the whole answer, only
        // half of it. Before init there is no pipeline yet, and init asks again.
        applySceneDepthNeed();
    }
    u32 depthLayers() const { return draw_list_.depthMask(); }

    /// Layers the camera about to be collected renders — see DrawList::setCullingMask.
    void setCullingMask(u32 mask) { draw_list_.setCullingMask(mask); }

    /**
     * @brief Names the view the camera about to be collected looks from, which is
     *        what its LOD levels are remembered under.
     *
     * @details Reset by begin(), so a camera that names none looks from the shared
     *          default view rather than inheriting the last camera's memory.
     */
    void setViewId(u32 view) { view_id_ = view; }
    void setPerspectiveClipPlanes(f32 nearPlane, f32 farPlane);
    // The back half of a 24-bit perspective depth buffer has roughly eight
    // steps left here. Switch before projection rounding can reach clear depth.
    static constexpr u32 widePerspectiveDepthRatio() { return 1u << 21; }

    /**
     * @brief The LOD decision @p view last made about @p entity: the level, what
     *        the bare thresholds asked for, the stand-ins reachable, the size.
     *
     * @details A read of what was RECORDED where the choice was made: an editor
     *          explaining a level has to agree with the frame that drew it, and
     *          the only way to be sure is to not compute it twice.
     */
    /** @brief What the last frames drew of `entity`'s Cluster LOD mesh (see RenderTypePlugin::clusterInspect). */
    bool clusterInspect(Entity entity, u32& outTriangles, u32& outClusters) const {
        for (const auto& plugin : plugins_) {
            if (plugin->clusterInspect(entity.id(), outTriangles, outClusters)) return true;
        }
        return false;
    }

    bool lodInspect(u32 view, Entity entity, u8& outLevel, u8& outUnbiased,
                    u8& outLevels, f32& outSize, const ecs::Registry* registry = nullptr) const {
        const auto state = lod_worlds_.find(registry);
        return state && state->inspect(view, entity, outLevel, outUnbiased, outLevels, outSize);
    }

    /** @brief The fade @p view is in for @p entity's levels: the level it is leaving and how far the new one has come, or false. */
    bool lodFading(u32 view, Entity entity, u8& outFrom, f32& outProgress, const ecs::Registry* registry = nullptr) const {
        const auto state = lod_worlds_.find(registry);
        return state && state->fading(view, entity, lod::kFadeSeconds, outFrom, outProgress);
    }

    /**
     * @brief Show @p level for @p entity in @p view instead of the level that
     *        view chose; @ref lod::kNoPreview goes back to choosing.
     *
     * @details View state, never component state: a group is authored policy and
     *          is the same everywhere. The choice is still made and remembered
     *          while a preview stands, so leaving one obeys the selector again.
     */
    void setLodPreview(u32 view, Entity entity, u8 level, ecs::Registry* registry = nullptr) {
        lod_worlds_.preview(registry, view, entity, level);
    }

    /** @brief How many (view, entity) pairs are held up for inspection. */
    usize lodPreviewCount() const { return lod_worlds_.previewCount(); }

    /**
     * @brief Shade @p view's meshes as @p mode says instead of as authored.
     *
     * @details View state, like a LOD preview: what the scene IS is the same
     *          everywhere, and what a creator wants to look at is decided by the
     *          window they are looking through.
     */
    void setViewShading(u32 view, ShadingMode mode) { view_shading_.set(view, mode); }
    /**
     * @brief The editor's selection in `view`, outlined on screen (by Entity::id()); empty clears it.
     * @details The selected meshes are drawn once more into a coverage mask, and a screen pass
     *          rings what the mask covers, brighter where the selection is in sight than where something stands in front of
     *          it. Its cost is the selection's draws and one screen pass, whatever the meshes' detail.
     */
    void setViewSelection(u32 view, const u32* ids, u32 count) {
        if (count == 0) { view_selection_.erase(view); return; }
        view_selection_[view] = std::unordered_set<u32>(ids, ids + count);
    }
    /**
     * @brief Capture the scene around @p position (world) into six @p face-pixel faces, one a frame, and read them back:
     *        a probe volume filled at run time (RenderFrameProbeCapture.cpp). A request replaces one in flight.
     */
    void requestProbeCapture(const glm::dvec3& position, u32 face);
    /** @brief 0 = not yet, 1 = ready (probeCapturePixels), 2 = none asked for or it failed. Between frames only. */
    i32 pollProbeCapture();
    /** @brief The six faces side by side, +X -X +Y -Y +Z -Z, RGBM over 8 in RGBA8 (alpha 0 = nothing drawn), rows bottom-up. */
    const std::vector<u8>& probeCapturePixels() const { return probe_capture_.pixels; }
    /** @brief The grid a volume reads instead of its own `probes` (a capture's), or an invalid handle to stop. */
    void setProbeVolumeOverride(u32 entity, resource::ProbeVolumeHandle grid);
    /** @brief The volume on @p entity reflects column @p slot of @p environment (an atlas built from captures, column 0 the
     *         sky); an invalid environment stops. Used only where no baked ReflectionProbe is. */
    void setProbeVolumeReflection(u32 entity, u32 environment, u32 slot) {
        if (environment != 0 && slot != 0) probe_reflections_[entity] = {environment, slot};
        else probe_reflections_.erase(entity);
    }

    /** @brief How many world units make a metre (the project's setting): what an inverse-square light measures in. */
    void setWorldUnitsPerMeter(f32 units) {
        world_units_per_meter_ = units > 0.0f ? units : 100.0f;
        // The same answer for every default that is a length: a material's unset params follow it (MaterialParamSlot::worldUnits).
        context_.materials().setWorldUnitsPerMeter(world_units_per_meter_);
    }

    /**
     * @brief Colour @p entity in @p view by how much @p joint moves each of its vertices.
     * @details View state like the shading beside it; an invalid entity goes back to none.
     */
    void setViewSkinWeights(u32 view, Entity entity, u32 joint) { view_shading_.setWeights(view, entity, joint); }

    /** @brief The mode @p view asked for; Shaded when it never did. */
    ShadingMode viewShading(u32 view) const { return view_shading_.get(view); }

    /**
     * @brief What each caster asked the shadow atlas for last frame, and what it got.
     *
     * @details The answer to "why does this object have no shadow", which the engine
     *          could not give at all: tiles handed out were counted, refusals were not.
     */
    const ShadowPlanReport& shadowPlan() const { return shadow_plan_; }

    struct CasterCacheStats {
        u32 shadowHeldBuilds = 0;
        u32 shadowMoverCollects = 0;
        u32 shadowListsKept = 0;
        u32 shadowHeldStale = 0;
        u32 coverBuilds = 0;
        u32 coverMoverCollects = 0;
        u32 coverDraws = 0;
        u32 coverKept = 0;
    };
    CasterCacheStats casterCacheStats() const {
        return {shadow_held_builds_, shadow_mover_collects_, shadow_lists_kept_, shadow_held_stale_,
                cover_builds_, cover_mover_collects_, cover_draws_total_, cover_kept_total_};
    }

    /**
     * @brief Which lights the cap turned away last frame, and why.
     *
     * @details The count was logged and the identities were not, so "why is this
     *          light dark" could only be answered by deleting lights until one
     *          came back.
     */
    const LightCapReport& lightCap() const { return light_cap_; }
    glm::vec4 primarySun() const { return context_.lights().primarySun(); }

    /**
     * @brief The editor view's own lighting, in place of the scene's.
     *
     * @details VIEW state, not scene state: nothing here is a component, nothing is
     *          saved, and a host that never calls the setter (every packaged build)
     *          lights the scene by its own lights exactly as before. In studio mode
     *          the frame ignores the scene's lights and lights with a neutral sky,
     *          a key and a fill, so a model the scene left dark can be read. The
     *          scene's environment may still be drawn as the BACKGROUND (`showSky`):
     *          seeing the sky and being lit by it are separate questions.
     */
    struct ViewLighting {
        bool studio = false;
        /// Degrees about +Y that the key and fill turn together.
        f32 rotation = 0.0f;
        f32 keyIntensity = 0.8f;
        f32 fillIntensity = 0.3f;
        /// Scales the neutral sky's light; the scene's own Ambient is not consulted.
        f32 skyIntensity = 1.0f;
        /// Draw the scene's environment as the background while studio-lit.
        bool showSky = false;
    };
    void setViewLighting(const ViewLighting& lighting) { view_lighting_ = lighting; }
    const ViewLighting& viewLighting() const { return view_lighting_; }
    /// Whether the frame found a scene environment it could draw as the background.
    bool sceneSkyAvailable() const { return scene_sky_available_; }

    /**
     * @brief Switch the frame to linear-light rendering (project colorSpace).
     * @details Sets the global ES_LINEAR shader input, linearizes CPU-side
     *          authored colors (lights, clears), and forces the post-process
     *          capture+blit so the final OETF encode always runs. Call before
     *          shaders compile; a later flip requires a reload.
     */
    void setColorSpace(bool linear);
    bool linearColor() const { return linear_color_; }

    /**
     * Asks for the captured frame's draws up to @p drawIndex. The replay runs on a
     * later frame, right after the pass that drew it, so it draws from that pass's
     * own list; the snapshot poll reports pending until then.
     */
    void replayToDrawCall(i32 drawIndex);
    /** Whether the replayed pass made as many draws as the captured one. False means
     *  the scene changed since the capture and the snapshot shows the later frame. */
    bool snapshotMatchesCapture() const { return snapshot_matches_; }
    const u8* getSnapshotPixels() const { return snapshot_pixels_.data(); }
    u32 getSnapshotSize() const { return static_cast<u32>(snapshot_pixels_.size()); }
    u32 getSnapshotWidth() const { return snapshot_w_; }
    u32 getSnapshotHeight() const { return snapshot_h_; }

    /**
     * Lands the replay snapshot's async readback: 0 = still pending (poll again
     * after yielding to the event loop), 1 = pixels are in the snapshot buffer
     * (getSnapshot* serve them), 2 = no readback in flight / it failed.
     * GL completes at request time, so the first poll reports 1 — callers use
     * one polling loop for both backends.
     */
    i32 pollSnapshotReadback();

    /**
     * Render @p registry once to an offscreen @p w×@p h target with @p viewProjection and read
     * the RGBA pixels back (queried via getPreview*). A self-contained mini-frame (no
     * post-process) reusing the real collect+execute path, so a material preview matches the
     * viewport exactly. The projection is relative to @p origin, independent of the viewport's
     * origin. Clobbers the transient draw list/pool, which the next real frame rebuilds.
     */
    bool renderToTarget(ecs::Registry& registry, const glm::mat4& viewProjection, u32 w, u32 h,
                        const glm::dvec3& origin = glm::dvec3(0.0));
    /**
     * A whole world into the same preview target: @p registry as a camera with
     * @p worldViewProjection sees it, then — when @p screenProjection is given —
     * its screen-space UI over it, as the overlay pass draws it. @p uiData is that
     * registry's laid-out UI; the frame's own binding, overlay projection and
     * render origin are restored afterwards, so the viewport's next frame is
     * untouched. @p lighting is the picture's own — the studio rig, or the
     * registry's lights — never whatever the viewport happens to be set to.
     * What a prefab preview draws: an instance in a world of its own.
     */
    bool renderRegistryToTarget(ecs::Registry& registry, Shared<const ecs::UIRenderData> uiData,
                                const glm::mat4& worldViewProjection, const glm::mat4* screenProjection,
                                const ViewLighting& lighting, u32 w, u32 h);
    const u8* getPreviewPixels() const { return preview_.pixels.data(); }
    u32 getPreviewSize() const { return static_cast<u32>(preview_.pixels.size()); }
    u32 getPreviewWidth() const { return preview_.width; }
    u32 getPreviewHeight() const { return preview_.height; }

    /** Lands the preview's async readback; same 0/1/2 contract as pollSnapshotReadback(). */
    i32 pollPreviewReadback();
    /// Draws the last preview left out because their program was still compiling: a picture to take again, not to keep.
    u32 previewWaitingForPrograms() const { return preview_.waiting; }

    // — Skeletal previews —————————————————————————————————————————————————————
    // Every call names its handle: no current preview, no mode, no begin/end
    // pair, so two in flight cannot reach each other whatever the call order.

    /** A skeletal preview's id. Carries a generation, so a destroyed one cannot
     *  come back pointing at whatever took its slot. */
    using SkeletalPreviewId = u64;

    /** A preview of @p w×@p h, or 0 when one cannot be made. */
    SkeletalPreviewId createSkeletalPreview(u32 w, u32 h);

    /** Hand one batch to @p id, which COPIES it: the caller may reuse its
     *  buffers the moment this returns. False for an id that is not live — a
     *  stale handle is a mistake worth hearing about, not a no-op. */
    bool submitSkeletalPreviewBatch(
        SkeletalPreviewId id,
        const f32* vertices, i32 vertexCount,
        const u16* indices, i32 indexCount,
        u32 textureId, i32 blendMode, const f32* transform16,
        i32 layer, f32 depth, u32 materialId, bool premultipliedColor = false);

    /**
     * Draw everything handed to @p id, and start its readback. CONSUMES the
     * batches, so a render that fails cannot draw last frame's pose again.
     *
     * Refused while this preview's readback is in flight — one at a time keeps a
     * landed image and the camera it was drawn with together.
     */
    bool renderSkeletalPreview(SkeletalPreviewId id, const glm::mat4& viewProjection);

    /** Lands @p id's readback: 0 pending, 1 pixels available, 2 nothing to read. */
    i32 pollSkeletalPreview(SkeletalPreviewId id);
    const u8* skeletalPreviewPixels(SkeletalPreviewId id) const;
    u32 skeletalPreviewSize(SkeletalPreviewId id) const;
    u32 skeletalPreviewWidth(SkeletalPreviewId id) const;
    u32 skeletalPreviewHeight(SkeletalPreviewId id) const;

    /**
     * End @p id. Ownership ends here and the id stops answering; the target and
     * any readback still in the device's hands are released the way every other
     * one is, so nothing lands in freed memory.
     */
    void destroySkeletalPreview(SkeletalPreviewId id);

    void addPlugin(std::unique_ptr<RenderTypePlugin> plugin);

    /**
     * @brief Make ready the programs @p entities will need, drawing nothing.
     *
     * @details Ordinary renderer code, reachable by anything inside the engine —
     *          a residency lifecycle that wants a cell render-ready before it is
     *          seen would call THIS. The only thing gated to test builds is the
     *          WASM adapter that lets a driver call it from outside.
     */
    RenderPrewarmResult prewarmPrograms(ecs::Registry& registry, const Entity* entities, u32 count);

    /** @brief The same readiness, from a prepared cell's own description — no
     *         entity of it need exist. */
    RenderPrewarmResult prewarmDocument(const MeshDocumentRecord* rows, u32 count);
    /// @p replay: the pass began with beginReplay, so the scene is already in the list; only the per-view steps run.
    void collectAll(ecs::Registry& registry, bool sceneGBuffer = true, bool replay = false);
    /** @brief Whether begin() opened a frame; false when it refused one for a lost device. */
    bool inFrame() const { return in_frame_; }
    /** @brief The vertex bytes staged for @p layout since the last begin(). */
    u32 stagedVertexBytes(LayoutId layout) const { return pool_.vertexBytesUsed(layout); }

    /**
     * @brief Whether the camera being rendered right now would draw something of
     *        @p layer at these world bounds.
     *
     * @details The frame's OWN frustum and culling mask, both set by `begin`
     *          for the camera in hand — asked rather than reimplemented, so
     *          geometry from outside `collect` is culled by the same fact.
     */
    bool visibleToCamera(i32 layer, const glm::vec3& center, const glm::vec3& halfExtents) const;

    u32 batchProgram(BatchVariant variant);
    u32 batchProgram(const std::vector<std::string>& features);
    u32 displayProgram(u32 program);
    /// @p program's PREMULTIPLY_OUTPUT twin when it is a batch variant that is not premultiplied already; else @p program.
    u32 premultipliedOutputProgram(u32 program);
    u32 logarithmicBatchProgram(u32 program);
    bool batchProgramFeatures(u32 program, std::vector<std::string>& features) const;

    static constexpr u32 STAGE_COUNT = 4;

#ifdef ES_ENABLE_PARTICLES
    /** Where emitters that simulate on the GPU queue their step, and find the buffer to draw (null before init). */
    GpuParticleWorlds* gpuParticleWorlds() { return gpu_particles_.get(); }
#endif
    /** The skin cache (SkinCache.hpp): what a skinned draw asks for the vertices this frame posed for it. */
    SkinCache* skinCache() { return skin_cache_.get(); }

private:
    GfxDevice& device_;
    RenderContext& context_;
    resource::ResourceManager& resource_manager_;
    ImmediateDraw* presented_overlay_draw_ = nullptr;

#ifdef ES_ENABLE_POSTPROCESS
    Unique<PostProcessPipeline> post_process_;
    /// The pass open now writes data (PassClear::data): the post chain sits it out.
    bool data_pass_ = false;
#endif
#ifdef ES_ENABLE_PARTICLES
    /// The compute-simulated particles' buffers live here, across frames: their state is the point of them.
    Unique<GpuParticleWorlds> gpu_particles_;
#endif
    Unique<SkinCache> skin_cache_;
    /// The frame whose skins were scheduled: once a frame, by its first collect.
    u64 skin_cache_frame_ = ~0ull;
    void declareSkinCache(ecs::Registry& registry);
    RenderTargetManager target_manager_;
    struct MaterialBake { u32 ticket; u32 material; u32 shader; u32 target; u32 x, y, w, h; glm::vec4 a, b; u32 projection = 0, receiver = 0, instances = 0; };
    /// Bakes asked for and not yet declared, and each ticket's state (0 waiting, 1 drawn, -1 failed).
    std::vector<MaterialBake> material_bakes_;
    std::vector<rg::ResourceId> projected_bake_resources_;
    std::unordered_map<u32, i32> material_bake_states_;
    u32 next_material_bake_ = 1;
    u32 material_bakes_drawn_ = 0;
    struct WaterSunField {
        TextureHandle texture = TextureHandle::Invalid;
        u32 target = 0;
        glm::dvec4 rect{};
        glm::vec4 depth{}, sun{};
        glm::vec3 sunDirection{};
        f64 level = 0.0;
    };
    WaterSunField water_sun_;
    /// The frame the bakes were last declared in: once a frame, by its first view.
    u64 material_bakes_frame_ = ~0ull;

    glm::mat4 view_projection_{1.0f};
    Frustum frustum_;
    /** See setShadowView: the view shadows are planned for while it is set, and its frustum (the receivers a sun's map is cut to). */
    /** See setTemporalView. */
    u32 temporal_view_ = 0;
    /** See setCollectView: the view the scene is collected for while it is set, and its frustum. */
    bool collect_view_set_ = false;
    glm::mat4 collect_view_projection_{1.0f};
    Frustum collect_frustum_;
    /** Whether the list in hand was collected for the shared view and can be drawn again from another (beginReplay). */
    bool replay_ready_ = false;
    /** The pass in hand began with beginReplay. */
    bool replaying_ = false;
    /** Everything begin() does once the list and pool are what this pass draws: the view, the device frame, the target. */
    void openView(const glm::mat4& view_projection, RenderTargetManager::Handle target, const PassClear& clear);
    /** History belongs to the camera on this target and to its eye when presenting in XR. */
    u64 temporalKey() const;
    bool shadow_view_set_ = false;
    glm::mat4 shadow_view_projection_{1.0f};
    Frustum shadow_frustum_;
    const glm::mat4& shadowViewProjection() const { return shadow_view_set_ ? shadow_view_projection_ : view_projection_; }
    const Frustum& shadowFrustum() const { return shadow_view_set_ ? shadow_frustum_ : frustum_; }
    /// The other half of this camera's cull, rebuilt from the scene each collect.
    OcclusionView occlusion_;
    /**
     * @brief Depth occlusion (QualityValue::DepthOcclusion): what a view drew, as an occluder for the frames after it.
     *
     * @details A pass after the scene reduces its depth to a grid of farthest depths (OcclusionView::kSize a side), read back
     *          without waiting; when it lands, the next collects of that view take it into the occlusion grid beside the
     *          declared boxes (OcclusionView::addDepthGrid). Per view, because a grid says what ONE eye saw. Only a grid
     *          at most kDepthOcclusionMaxAge renders of that view old is used: what moved in the scene since is the one thing
     *          it cannot know, and a few frames bound how late something stepping out from behind a mover can appear.
     */
    struct DepthOcclusionGrid {
        ReadbackHandle readback = ReadbackHandle::Invalid;
        /// The blocks something that moves stood in when the grid was drawn: never taken (see markDepthOcclusionMovers).
        std::vector<u8> pendingMovers;
        std::vector<u8> movers;
        glm::mat4 pendingViewProjection{1.0f};
        glm::vec4 pendingClipPlanes{0.0f};
        glm::dvec3 pendingOrigin{0.0};
        u64 pendingRender = 0;
        u64 pendingSceneRender = 0;
        u64 sceneRender = 0;
        std::vector<f32> depth;
        glm::mat4 viewProjection{1.0f};
        glm::vec4 clipPlanes{0.0f};
        glm::dvec3 origin{0.0};
        u64 render = 0;
        u64 renders = 0;
        u32 drawnBlocks = 0;
        bool valid = false;
        /// What the newest grid blocks through the view it was last asked from (OcclusionView::depthGridCells).
        std::vector<f32> cells;
        glm::mat4 cellsView{1.0f};
        glm::vec4 cellsClipPlanes{0.0f};
        f32 cellsMoved = -1.0f;
        u32 cellsSize = 0;
        u32 cellsTaken = 0;
        bool cellsKnown = false;
    };
    /// Renders of its view a grid is used for. What moves is left out of it, and the eye's own move is judged block by block, so
    /// this bounds what neither sees: something that stood still for a long time and then went (a door torn off, an entity removed
    /// is caught by the activity epoch).
    static constexpr u64 kDepthOcclusionMaxAge = 120;
    /// A mesh whose transform was written within this many renders, or that has a skin, moves: it hides nothing through a grid.
    static constexpr u64 kDepthOcclusionMoverRenders = 120;
    std::unordered_map<u32, std::pair<Entity, u64>> depth_movers_;
    u64 depth_movers_registry_ = 0;
    u32 depth_movers_tick_ = 0;
    u32 depth_movers_activity_ = 0;
    u64 depth_movers_render_ = 0;
    /// The first render after the latest occluder change (counted across all views).
    u64 depth_occlusion_valid_from_ = 0;
    /// Rebasing and bounds are read during collection. The raster view projects them into the readback grid.
    std::vector<std::pair<glm::vec3, glm::vec3>> depth_occlusion_mover_bounds_;
    void trackDepthOcclusionMovers(ecs::Registry& registry);
    void collectDepthOcclusionMoverBounds(ecs::Registry& registry);
    void markDepthOcclusionMovers(const glm::mat4& rasterView, std::vector<u8>& mask) const;
    std::unordered_map<u32, DepthOcclusionGrid> depth_occlusion_;
    Unique<Framebuffer> depth_occlusion_target_;
    /// This render's grid: the view it is for and whether its pass is in the graph (and so needs reading back after it).
    bool depth_occlusion_drawn_ = false;
    bool depth_occlusion_reduced_ = false;
    glm::mat4 depth_occlusion_view_projection_{1.0f};
    /// What the collect took from a grid this render, for the counters.
    u32 depth_occlusion_texels_ = 0;
    u32 depth_occlusion_age_ = 0;
    bool depthOcclusionWanted() const;
    void declareDepthOcclusionPass();
    void requestDepthOcclusionReadback();
    void takeDepthOcclusion(ecs::Registry& registry);
    RenderTargetManager::Handle current_target_ = 0;
    RenderStage current_stage_ = RenderStage::Transparent;

    // Polls + lands one async readback: takes into @p pixels when Ready and
    // resets @p handle. Returns the 0/1/2 contract of the public poll methods.
    i32 pollReadback(ReadbackHandle& handle, std::vector<u8>& pixels, u32 w, u32 h);

    /**
     * The collect+execute body every preview shares, with an explicit target.
     *
     * @p extraSkeletalBatches replay AFTER `collectAll` — before it the draw
     * list is cleared and they are dropped. A span, not a callback: a hook here
     * would become where every future pass is inserted.
     */
    RenderTarget* preparePreviewTarget(PreviewSurface& surface, u32 w, u32 h);
    bool renderSurface(ecs::Registry& registry, const glm::mat4& viewProjection,
                       PreviewSurface& surface, u32 w, u32 h,
                       std::span<const PendingSkeletalBatch> extraSkeletalBatches,
                       const glm::dvec3& origin);

    Stats stats_;
    /**
     * ONE per frame, spanning the graph. GL's TIME_ELAPSED has a single global
     * target and WebGPU's timestamps land in one queue, so a timer opened inside
     * this one's span ends this query on GL and steals this reading on WebGPU.
     */
    GpuTimer gpu_timer_;
    /// Per-pass GPU times, made the first frame the profiler is on (it costs a query per pass).
    Unique<rg::PassTimer> pass_timer_;
    /// The profiler keeps a scope's name by pointer: "pass/<name>" per pass name, made once. Keyed by the timer's interned name.
    std::unordered_map<const char*, std::string> pass_scope_names_;
    /// The frame's GPU timing is open (its first graph opened it; endFrame closes it), and whether by pass or as one span.
    bool gpu_frame_open_ = false;
    bool gpu_frame_passes_ = false;
    bool gpu_detail_ = false;
    /// The graph's timer while it runs, so the scene's draws can be told to it a shader at a time (see drawScene).
    rg::PassTimer* running_pass_timer_ = nullptr;
    bool gpuDetailWanted() const;
    FrameCapture frame_capture_;
    std::vector<u8> snapshot_pixels_;
    RenderTargetManager::Handle replay_rt_ = 0;
    ReadbackHandle snapshot_readback_ = ReadbackHandle::Invalid;
    i32 replay_pass_ = -1;
    i32 replay_draw_ = -1;
    bool snapshot_matches_ = false;
    void runPendingReplay(const glm::mat4& projection, u32 w, u32 h);
    void tallyPass(const DrawList& list);
    void publishFrameCounters();
    u32 frame_merged_ = 0;
    u32 frame_breaks_[static_cast<u32>(BatchBreak::Count)] = {};
    u32 snapshot_w_ = 0;
    u32 snapshot_h_ = 0;
    PreviewSurface preview_;

    /** One editor preview: its own scene, its own surface, its own pending work. */
    struct SkeletalPreview {
        ecs::Registry registry;
        Entity entity{};
        std::vector<PendingSkeletalBatch> pending;
        PreviewSurface surface;
    };
    /// The view an offscreen preview looks from: its own, so a thumbnail neither
    /// reads nor writes the level a camera settled on for the same object.
    static constexpr u32 kPreviewViewId = 0xFFFFFFFEu;

    u32 view_id_ = 0;
    lod::LodWorlds lod_worlds_;
    ViewShading view_shading_;
    lod::SelectionCounts lod_counts_;

    std::unordered_map<SkeletalPreviewId, Unique<SkeletalPreview>> skeletal_previews_;
    /** Never reused, so a destroyed id can only ever be a destroyed id. */
    SkeletalPreviewId next_skeletal_preview_ = 1;

    SkeletalPreview* skeletalPreview(SkeletalPreviewId id);
    const SkeletalPreview* skeletalPreview(SkeletalPreviewId id) const;
    bool in_frame_ = false;
    bool flushed_ = false;
    /// Depth state for the capture's attachment — see applySceneDepthNeed.
    /// Latched on for good: what once resolved by depth may leave the frustum.
    bool depth_seen_ = false;
    /// This frame's cameras, OR-ed; rolled into depth_seen_ at the next beginFrame.
    bool frame_depth_seen_ = false;
    /// A draw last frame could not work without a picture of the scene, so this frame's scene is drawn where one can be read.
    bool scene_picture_seen_ = false;
    bool frame_scene_picture_seen_ = false;
    /// Whether this frame collected at all — an uncollected frame answers nothing,
    /// so it must not be read as "nothing here needs depth".
    bool frame_collected_ = false;
    /// Whether ANY frame has answered yet. Until one has, the answer is "give it one".
    bool depth_answered_ = false;
    u32 width_ = 0;
    u32 height_ = 0;

    std::unordered_map<u32, ScissorRect> clip_rects_;
    std::unordered_map<u32, ClipConstants> soft_clips_;

    struct EntityStencilInfo {
        i32 ref_value = 0;
        bool is_mask = false;
        bool hierarchical = false;
    };
    std::unordered_map<u32, EntityStencilInfo> stencil_masks_;

    u32 batch_shader_id_ = 0;
    std::unordered_map<std::string, resource::ShaderHandle> batch_variants_;
    /// A batch program and the PREMULTIPLY_OUTPUT twin it is drawn with under Multiply or Screen (itself when it has none).
    std::unordered_map<u32, u32> premultiplied_programs_;
    std::unordered_map<u32, u32> logarithmic_batch_programs_;
    std::array<const resource::ShaderHandle*, static_cast<usize>(BatchVariant::Count)> batch_variant_handles_{};
    TransientBufferPool pool_;
    DrawList draw_list_;
    bool linear_color_ = false;
    ClipState clip_state_;
    std::vector<std::unique_ptr<RenderTypePlugin>> plugins_;

    RenderFrameContext makeContext();
    /** makeContext for the shadow passes: the view and the eye they are planned for (setShadowView), which a shared view makes one
     *  for every camera of the frame, so what the casters are keyed and chosen by does not move from eye to eye. */
    RenderFrameContext makeShadowContext();
    void buildClipState();
    /// Resolves every SpriteMask into the stencil refs the draw path reads.
    void buildSpriteMasks(ecs::Registry& registry);
    /// Resolves every SortingGroup into the per-entity identity the draw path reads.
    void buildSortingGroups(ecs::Registry& registry);
    /// The hierarchy position of every entity, for the layers that paint in tree order (DrawList::setTreeMask).
    void buildTreeSequence(ecs::Registry& registry);
    std::vector<Entity> tree_pending_;
    /// Adds a finalized list's cost to this frame's tally (see the definition).
    void accumulateStats(const DrawList& list);
    /// The overlay pass's body: the projection its geometry was built for, then
    /// the list. Runs inside the graph, like every other pass's draw.
    void drawScreenOverlay();

    /**
     * @brief Tells the capture whether to carry a depth attachment.
     *
     * @details Chosen when the capture is BUILT, before this frame has collected,
     *          so the PREVIOUS frame answers and an unanswered one (boot) gets
     *          depth. Released once a frame proves nothing needs it, latched on
     *          once anything does — culling would make a per-frame answer flap.
     */
    void applySceneDepthNeed();
    /// Gathers the scene's enabled Light components into the per-frame LightConstants UBO
    /// (point/directional into the light array, ambient summed). Run each frame in collectAll;
    /// flush() uploads + binds the result so Lit material shaders read it.
    void collectLights(ecs::Registry& registry);
    /// collectLights' studio branch: the view's neutral light in place of the scene's.
    void collectStudioLights(ecs::Registry& registry);

    /** @brief Gathers the frame's LightProbeVolume components into the ProbeStore. */
    void collectProbes(ecs::Registry& registry);

    /**
     * @brief Rasterises the scene's declared occluders into this camera's
     *        @ref occlusion_, which the collect below then tests bounds against.
     */
    void collectOccluders(ecs::Registry& registry);

    /** @brief Gathers the scene's reflection probes and binds the atlas they name. */
    void collectReflections(ecs::Registry& registry);
    void declarePlanarReflection(ecs::Registry& registry);
    void declareProbeCapture(ecs::Registry& registry);
    void collectProbeFace(ecs::Registry& registry);
    void executeProbeFace();
    struct ProbeCapture {
        enum class State : u8 { Idle, Capturing, Drawn, Reading };
        State state = State::Idle;
        glm::dvec3 position{0.0};
        u32 face = 32;
        u32 next = 0;
        u64 frame = ~0ull;
        glm::mat4 viewProjection{1.0f};
        Unique<Framebuffer> faces[6];
        Unique<Framebuffer> atlas;
        BufferHandle frameUbo = BufferHandle::Invalid;
        ReadbackHandle readback = ReadbackHandle::Invalid;
        std::vector<u8> pixels;
    };
    ProbeCapture probe_capture_;
    std::unordered_map<u32, resource::ProbeVolumeHandle> probe_overrides_;
    struct CapturedReflection { u32 environment = 0; u32 slot = 0; };
    std::unordered_map<u32, CapturedReflection> probe_reflections_;
    void collectPlanarReflection(ecs::Registry& registry, u32 view);
    void executePlanarReflection(u32 view);
    struct PlanarCapture {
        Unique<Framebuffer> target;
        BufferHandle frameUbo = BufferHandle::Invalid;
        Entity receiver = INVALID_ENTITY;
        PlanarReflectionCamera camera;
        glm::dvec3 origin{0.0};
        u64 lastSeen = 0;
        u64 generation = 0;
        u32 revision = 0;
        u32 mask = 0xFFFFFFFFu;
        f32 lastTime = -1.0f;
        u32 draws = 0;
        u32 rejected = 0;
        bool valid = false;
    };
    std::unordered_map<u32, PlanarCapture> planar_captures_;
    TransientBufferPool planar_pool_{device_};
    TransientBufferPool probe_pool_{device_};
    DrawList probe_list_;
    f32 world_units_per_meter_ = 100.0f;
    /// The probe volumes' grids, packed for the per-pixel read (ProbeStore::layoutAtlas). Remade only when a grid
    /// or the set of grids changes, so a still scene uploads it once.
    Unique<Texture> probe_atlas_;
    std::vector<u16> probe_atlas_texels_;
    DrawList planar_list_;
    u64 planar_frame_ = 0;
    f32 planar_elapsed_ = 0;
    f32 elapsed_ = 0;
    f32 planar_scale_ = 0.5f;
    bool planar_float_refused_ = false;
    u32 planar_max_size_ = 1024;
    f32 planar_rate_ = 0;
    bool planar_capped_ = false;
    Entity planar_receiver_ = INVALID_ENTITY;
    u32 planar_texture_ = 0;
    /// Each impostor's atlas, by raw entity id: set by the SDK's bake, read by the mesh collect.
    std::unordered_map<u32, ImpostorAtlas> impostor_atlases_;
    /// The largest side each texture was asked for since the SDK last took the record (texture streaming).
    std::unordered_map<u32, f32> texture_wants_;
    PlanarConstants planar_constants_;
    glm::vec4 scene_clear_{0.0f, 0.0f, 0.0f, 1.0f};
    rg::ResourceId planar_resource_ = rg::kNoResource;
    void releasePlanarCaptures();

    /// Makes this ambient light the frame's environment, when it names one that is
    /// loaded; `scale` (colour times intensity) is folded into the coefficients.
    /// @p withoutSun lights with the sky alone, where a light casts its sun.
    /// @return false when it names none, leaving the caller to add a flat term.
    bool collectEnvironment(const ecs::Light& light, const glm::vec3& scale, bool withoutSun);
    /// The environment an Ambient light lights with: its own, else the sky's (setSkyEnvironment).
    resource::EnvironmentHandle environmentOf(const ecs::Light& light) const;
    resource::EnvironmentHandle sky_environment_{};
    /**
     * @brief Decides what the shadow pass will draw, without drawing any of it.
     *
     * @details Runs in collectAll, where nothing may touch the GPU: it allocates
     *          the squares, builds each projection and drops the ones whose frustum
     *          misses the scene. The tiles are published before the scene collects,
     *          because the atlas id travels into every receiving draw's key.
     */
    void buildShadowPlan(ecs::Registry& registry);
    /**
     * @brief Declares the pass that fills the atlas, ahead of the scene that reads it.
     *
     * @details Ordering is the graph's to know, not a matter of this call coming
     *          first: the scene names the atlas, so the graph keeps this pass alive
     *          and runs it before the one that samples it. @p registry is captured
     *          for the collect the pass does, and outlives execute().
     */
    void declareShadowPass(ecs::Registry& registry);
    /// The queued material bakes, as passes before the scene (queueMaterialBake).
    void declareMaterialBakes(ecs::Registry& registry);
#ifdef ES_ENABLE_POSTPROCESS
    struct ReceiverCapture {
        explicit ReceiverCapture(GfxDevice& device) : pool(device) {}
        ~ReceiverCapture() {
            pool.shutdown();
            if (constants != BufferHandle::Invalid) pool.device().deleteBuffer(constants);
        }
        u32 bakeTarget = 0;
        TransientBufferPool pool;
        DrawList draws;
        BufferHandle constants = BufferHandle::Invalid;
        Unique<Framebuffer> target;
        u64 key = 0;
        bool valid = false;
    };
    struct ReceiverMaps {
        rg::ResourceId fixed = rg::kNoResource, moving = rg::kNoResource;
        glm::vec4 window{0, 0, 1, 0};
    };
    std::vector<Unique<ReceiverCapture>> receiver_captures_;
    ReceiverMaps declareCausticReceivers(ecs::Registry& registry, const MaterialBake& bake, const glm::vec4& sun,
                                       glm::dvec2 lowerCorner, f64 heightOrigin, usize index);
#endif
    /// Collects every planned square's occluders into its list, and answers what they would draw as one number
    /// (shadow_drawn_key_): the squares, their views, the draws, their records and their materials. False when
    /// something in them can change without the number changing (a material that moves its vertices, records a
    /// compute pass wrote), and the atlas must be drawn whatever the number says.
    enum class ShadowTextureChange : u8 { None, Contents, Binding };
    bool collectShadowViews(ecs::Registry& registry, u64 inputs, bool vouched, u64 heldInputs, bool heldVouched,
                            ShadowTextureChange textureChange, u64& key);
    void collectShadowLists(ecs::Registry& registry, CasterSplit split, TransientBufferPool& pool, std::vector<DrawList>& lists,
                            u32& culled);
    u32 shadowViewDraws(usize vi) const;
    /// The shadow pass's body: the lists collectShadowViews made, drawn. The graph has bound and cleared the atlas.
    void executeShadowPass();

    /**
     * @brief Gathers the frame's 2D occluders and hands the casting lights a mask channel.
     *
     * @details Runs inside collectLights, where nothing may touch the GPU: it turns each
     *          enabled ShadowCaster2D into world-space edges and picks which lights the
     *          mask can carry. A light past the cap keeps lighting the scene and stops
     *          shadowing — said out loud in the plan rather than silently.
     */
    void collectShadow2D(ecs::Registry& registry);
    /// The edges of the painted cells of each tilemap layer that casts 2D shadows, as open segments in shadow_rings_2d_.
    void collectTileShadows2D(ecs::Registry& registry);

    /// Whether some light has a cookie the shape mask will draw, which keeps the texture unit the second shadow mask would take.

    /// Declares the pass that draws the mask, ahead of the scene that samples it.
    void declareShadow2DPass();

    /// The mask pass's body: the shadow each edge casts from each light, drawn with MIN
    /// blending so a fragment keeps the darkest claim on it. The graph cleared the target.
    void executeShadow2DPass(u32 mask);

    /// Fills the vertices of mask @p mask (0: channels 0 to 3, 1: channels 4 to 7) with the geometry its pass draws; answers
    /// false when what they were built from has not changed and they were kept as they stood.
    bool buildShadow2DGeometry(u32 mask);

    /// Frees the mask's own GPU objects. Called while the device is still valid.
    void releaseShadow2DResources();

    /**
     * @brief The frame's screen-space layers: one RGBA8 2D array the size of the target, which every lit program reads at one unit.
     *
     * @details What the engine hands lit shading per pixel of the screen (the 2D shadow mask, the 2D light-shape mask, and what comes
     *          later) is a layer of this array rather than a texture on a unit of its own, so a new kind costs a layer and not one
     *          of the 16 textures a fragment stage has on every device. Layer 0 is the first 2D shadow mask; layer 1 the shape mask,
     *          or in a frame with no cookie the second shadow mask (lights 5 to 8). Called once the collects have said which this
     *          frame draws, before any pass is declared: every layer of the frame is imported from one array, and one that grew
     *          after a layer was imported would leave that layer drawing into the old one.
     */
    void prepareFrameScreen();
    /// The graph resource a pass draws layer @p layer of the frame's array through.
    rg::ResourceId frameScreenLayer(u32 layer);
    /// Frees every cached array. Called while the device is still valid.
    void releaseFrameScreen();
    /// What FRAME_SCREEN_TEXTURE_UNIT holds while this camera's scene draws: its array, or Invalid where it draws no layer.
    TextureHandle frameScreenTexture();

    /// Compiles the mask shader on first use, and says whether it is usable.
    bool ensureShadow2DShader();

    /// Whether this frame drew a mask — what the batch's slot budget and the sampler
    /// binding both key off.
    bool shadow2DActive() const { return shadow_2d_masks_[0].textureId != 0; }

    /**
     * @brief Gathers the frame's SHAPED lights and hands each one a shape-mask channel.
     *
     * @details The sibling of collectShadow2D, in the same no-GPU phase: a light with a
     *          cookie gets a channel, and past the cap a light lights without a shape.
     */
    void collectShape2D(ecs::Registry& registry, std::span<const Entity> loopEntities);

    /// Declares the pass that draws the shape mask, ahead of the scene that samples it.
    void declareShape2DPass();

    /// The shape pass's body: one textured quad per shaped light, into its own channel.
    void executeShape2DPass();

    /// Frees the shape mask's own GPU objects. Called while the device is still valid.
    void releaseShape2DResources();

    /// Compiles the shape shader on first use, and says whether it is usable.
    bool ensureShape2DShader();

    /// Whether this frame drew a shape mask.
    bool shape2DActive() const { return shape_2d_texture_id_ != 0; }

    /**
     * @brief The 2D scene's global illumination (RenderFrameRadiance2D.cpp): what emits and what stops light, drawn small
     *        for this camera, and the targets its radiance cascades are gathered through. No GPU work; nothing without a
     *        GlobalIllumination2D in the scene.
     */
    void collectRadiance2D(ecs::Registry& registry);
    /// The passes that draw it, ending on the light a flat surface reads, which the scene pass depends on.
    void declareRadiance2DPasses();
    void executeRadiance2DPass(u32 pass);
    bool ensureRadiance2DShaders();
    void releaseRadiance2DResources();

    /// Grows the per-view frame-constant buffers to @p count and no further.
    void ensureShadowFrameUbos(u32 count);

    /// Deletes them. Device loss and shutdown: the handles name nothing afterwards.
    void releaseShadowFrameUbos();
    /// The scene pass's body: the draw, and the constants it needs current.
    void drawScene(DrawList::Phase phase = DrawList::Phase::All);
    void selectSceneDepthEncoding();
    /// Shared colour submission for scene and reflected views, including the quality policy's depth prepass and shader timings.
    void submitColorList(DrawList& list, TransientBufferPool& buffers, FrameCapture* capture,
                         DrawList::Phase phase, const char* prepassCounter);
    /// Drops the atlas texture id the frame published; its target is the graph's
    /// to give back.
    void releaseFrameTargets();

    struct MeshBounds {
        glm::vec3 min{0.0f}, max{0.0f};
        bool valid = false;
        void includeBounds(const glm::vec3& lo, const glm::vec3& hi) {
            min = valid ? glm::min(min, lo) : lo;
            max = valid ? glm::max(max, hi) : hi;
            valid = true;
        }
    };
    struct ShadowBounds { MeshBounds all, casters, hair; };
    /// One traversal supplies receiver coverage, caster depth and the hair focus cascade from the geometry actually drawn.
    ShadowBounds gatherShadowBounds(ecs::Registry& registry, bool includeHair);
    /// Opens the frame's own target with @p clear's load-op, for begin() to bind it
    /// eagerly. Every other pass of the frame is the graph's to open.
    void openPass(const PassClear& clear, RenderTargetManager::Handle target);
    u32 initBatchShader();
    const resource::ShaderHandle& batchVariantHandle(const std::vector<std::string>& features);
    resource::ShaderHandle compileBatchVariant(const std::vector<std::string>& features);

    /**
     * @brief What a light needs a shadow map FOR — everything the pass differs by.
     *
     * @details A sun's map covers a stretch of the view, a spot's its cone and a point's
     *          every direction, so the three build different projections and share the
     *          pass after that. A description rather than a flag on the light, because
     *          the cap sort reorders those and this has to survive it.
     */
    struct ShadowCaster {
        u32 slot = 0;
        /// The light that asked. Carried for the same reason `slot` is — the cap sort
        /// reorders these, and a refusal has to be able to name who was refused.
        Entity light{};
        ShadowShape shape = ShadowShape::Box;
        /// Which way it points — the aim, not the direction light travels. A cube aims
        /// six ways of its own and reads none of it.
        glm::vec3 dir{0.0f, 0.0f, -1.0f};
        /// Where it stands. Cone and cube only; a sun has no position.
        glm::vec3 pos{0.0f};
        /// Box: a fixed reach, or 0 to fit what the camera can see.
        f32 extent = 0.0f;
        /// Cone and cube: how far the falloff reaches, and how wide one cone opens in
        /// degrees — a cube's six are right angles and do not read the angle.
        f32 range = 0.0f;
        f32 outerAngle = 0.0f;
        f32 split = 0.75f;
        f32 bias = 1.5f;
        f32 slopeFloor = 0.15f;
    };
    /// A collected light and the map it asked for, if any. Paired rather than flagged
    /// inside the GPU struct, because the cap sort reorders these and the answer has
    /// to travel with the light.
    struct CollectedLight {
        GpuLight gpu;
        bool castsMeshShadow;
        ShadowCaster caster;
    };
    std::vector<CollectedLight> light_scratch_;  // reused across frames; collectLights only
    struct LightOrder {
        f32 brightness;
        u32 priority;
        u32 index;
    };
    std::vector<LightOrder> light_order_scratch_;
    /// Every light that asked for a map this frame, in UBO slot order. Written by
    /// collectLights, read by buildShadowPlan; empty = nobody asked.
    std::vector<ShadowCaster> shadow_casters_;
    /// The directional light the sky's clouds shade (the first in slot order, which is the one a sky takes for its sun): its slot
    /// and the way its rays travel, as collectLights found it; slot -1 when the frame has none.
    i32 cloud_sun_slot_ = -1;
    glm::vec3 cloud_sun_aim_{0.0f, -1.0f, 0.0f};
    /// The atlas tile the sky draws the sun's cloud shadow into this frame, or -1, and the matrix it is drawn and read through:
    /// along the sun's rays, round the camera, as a cloud shadow map.
    i32 cloud_tile_ = -1;
    glm::mat4 cloud_matrix_{1.0f};
    /// This frame's cloud map: how far it reaches each way (km), and the height of the eye it is drawn for (world units).
    f32 cloud_extent_km_ = 0.0f;
    f32 cloud_eye_y_ = 0.0f;
    glm::vec3 cloud_frame_eye_{0.0f};
    /// What the cloud map in the atlas was drawn from. Clouds drift a metre or so a frame against a texel of tens of metres, so the map
    /// is kept, and drawn again a strip at a time (planCloudStrips): the whole of it when what it is drawn into or through changed (the
    /// atlas, the tile, its matrix, the sky's settings), a strip when what that strip was drawn from moved most of half a texel.
    struct CloudShadowHeld {
        bool valid = false;
        /// The tile's texels in the atlas: the rest of the atlas may be laid out again around it (the sun's cascades follow the eye)
        /// without touching what it holds.
        u32 tileX = 0, tileY = 0, tileSide = 0;
        u64 generation = 0;
        u32 target = 0;
        u32 targetWidth = 0;
        glm::mat4 matrix{1.0f};
        glm::dvec3 origin{0.0};
        /// The eye that defines the cloud plane of a spherical sky. Zero for a flat sky.
        glm::vec3 frameEye{0.0f};
        u64 params = 0;
    };
    /// What a strip of the map was drawn from: the inputs that move a little every frame.
    struct CloudStripHeld {
        bool valid = false;
        glm::vec3 sun{0.0f};
        f32 eyeY = 0.0f;
        glm::vec2 drift{0.0f};
        glm::vec2 drift2{0.0f};
        f32 evolve = 0.0f;
        glm::vec3 weather{0.0f};
        u32 age = 0;
    };
    /// Rows of the tile drawn as one strip: a quarter of the map's cost on a frame that draws one.
    static constexpr u32 kCloudStrips = 4;
    static constexpr u32 kAllCloudStrips = (1u << kCloudStrips) - 1u;
    CloudShadowHeld cloud_held_;
    CloudStripHeld cloud_strips_[kCloudStrips];
    /// What this frame's strips will hold once its pass has run; the pass records them.
    CloudShadowHeld cloud_pending_;
    CloudStripHeld cloud_strip_pending_;
    /// The map's reach each way in world units.
    f32 cloud_extent_world_ = 0.0f;
    /// Where the cloud map stands (in the world, not from the render origin) and along which rays: kept while the eye stays within an
    /// eighth of the map's reach of it and the sun within the turn that moves a shadow half a texel, so a camera on the move or a sun
    /// crossing the sky does not draw the whole map again every few metres or every frame.
    bool cloud_anchor_valid_ = false;
    glm::dvec3 cloud_anchor_{0.0};
    glm::vec3 cloud_anchor_aim_{0.0f, -1.0f, 0.0f};
    f32 cloud_anchor_extent_ = 0.0f;
    u32 cloud_anchor_side_ = 0;
    u64 cloud_recentres_ = 0;
    /// A map recentred (or turned to a new sun) while the one in the atlas still serves is drawn here a strip a frame, the old one read
    /// meanwhile, then copied into the tile whole on the frame that takes its anchor: no frame pays for the whole map at once.
    Unique<Framebuffer> cloud_stage_;
    struct CloudNext {
        bool active = false;
        /// Strips drawn into the stage so far, in order.
        u32 staged = 0;
        u64 params = 0;
        u64 generation = 0;
        glm::dvec3 anchor{0.0};
        glm::vec3 aim{0.0f, -1.0f, 0.0f};
        glm::mat4 matrix{1.0f};
        CloudStripHeld strips[kCloudStrips];
    };
    CloudNext cloud_next_;
    /// This frame takes the staged map: its anchor is the map's, and the stage is copied into the tile before the scene reads it.
    bool cloud_swap_ = false;
    /// What this frame's map is drawn from, in @p shape and @p strip. False when no sky casts a map this frame.
    bool cloudInputs(CloudShadowHeld& shape, CloudStripHeld& strip) const;
    /// How far a strip's inputs have moved, in units of the tolerance for one tile.
    f32 cloudStripMovement(const CloudStripHeld& strip, const CloudStripHeld& now, u32 tileSide) const;
    /// The strips to draw this frame (a bit each), the atlas kept as it is unless @p atlasCleared: all of them when the map's shape
    /// changed, else those whose inputs moved past what a texel allows, else the one that moved most once it is halfway there.
    u32 planCloudStrips(bool atlasCleared) const;
    u64 cloud_draws_total_ = 0;
    u64 cloud_kept_total_ = 0;
    /// The frame's render targets, borrowed by shape and given back when the
    /// frame is done with them — shared with the post chains, which is what lets
    /// the atlas be a loan rather than a framebuffer held for the whole run.
    rg::TargetPool target_pool_;
    /// Every pass a frame runs, declared in one place and executed in end():
    /// the scene, and the post chains that read it. One per CAMERA, which is
    /// what a chain has always been — begin() opens it, end() runs it.
    rg::RenderGraph graph_;
    /// What the scene draws into, declared at begin(): the post capture when a
    /// chain is engaged, the frame's own target otherwise.
    rg::ResourceId scene_resource_ = rg::kNoResource;
    /// The framebuffer behind it, bound eagerly so a host draw between calls
    /// (the editor's grid) lands in the scene rather than on the screen.
    FramebufferHandle scene_fbo_ = FramebufferHandle::Default;
    /// The camera's rect within its target; the scene pass carries it.
    GfxDevice::Viewport scene_viewport_{};
    /**
     * @brief One occluder's outline in @ref shadow_points_2d_ — what a shadow is cast from.
     *
     * @details A ring rather than loose edges: a shadow is thrown by the SILHOUETTE —
     *          the two points of the outline a light sees the edges of — and what lies
     *          behind it is one shadow. Per edge, the shadows of one box overlap, and
     *          the overlap is a question a ring never raises.
     */
    struct ShadowRing2D {
        u32 first = 0;
        u32 count = 0;
        /// The middle of its points and how far the furthest is from it: what a light tests its reach against.
        glm::vec2 centre{0.0f};
        f32 radius = 0.0f;
        /// Whether the shape lies in its own shadow (ShadowCaster2D::selfShadow); without, its shadow starts at its back edges.
        bool selfShadow = true;
        /// +1 when its points run anticlockwise, -1 clockwise: which side of an edge is outside.
        f32 winding = 1.0f;
        /// A single edge (two points) rather than a closed shape: only its own right-hand side is outside (a tile wall's).
        bool open = false;
        bool operator==(const ShadowRing2D&) const = default;
    };

    /** @brief A light whose 2D shadows the frame draws, and the mask channel it owns. */
    struct Shadow2DLight {
        /// Where it stands. A directional light has no position and uses @ref dir.
        glm::vec2 pos{0.0f};
        /// The way a directional light's rays travel; zero for the others.
        glm::vec2 dir{0.0f};
        /// How far its shadows reach: a point/spot light's radius, a directional
        /// light's march distance. Past it the light contributes nothing to shadow.
        f32 reach = 0.0f;
        /// Half-extent of the source, in world units — what widens the penumbra.
        f32 softness = 0.0f;
        /// Its slot in the light array (or, for a tiled light, its index in the tiled list), which is what the channel is recorded against.
        u32 slot = 0;
        /// The mask channel it draws into and is read from. Lights that cannot meet share one (see ShadowChannels2D.hpp).
        u32 channel = 0;
        /// A light of the tiled list, past the loop's sixteen.
        bool tiled = false;
        bool directional = false;
        bool operator==(const Shadow2DLight&) const = default;
    };

    std::vector<glm::vec2> shadow_points_2d_;
    std::vector<ShadowRing2D> shadow_rings_2d_;
    /// A casting tilemap layer's open edges in its own units, rebuilt when its tiles change; keyed by registry and entity.
    struct TileShadowEdges2D {
        u32 generation = 0;
        u32 revision = 0;
        u32 erased = 0;
        glm::vec2 cell{0.0f};
        bool built = false;
        bool seen = false;
        std::vector<glm::vec2> points;
        /// Its painted cells as triangles (three points each, its own units): what 2D GI fills. An orthogonal layer's are its cells
        /// merged into rectangles within each chunk; another grid's, each cell's diamond or hexagon.
        std::vector<glm::vec2> fill;
        /// Where it stands this frame (collectTileShadows2D): placed when its origin entity has a Transform.
        bool placed = false;
        glm::vec3 origin{0.0f};
        glm::vec2 turn{1.0f, 0.0f};
        glm::vec2 offset{0.0f};
    };
    std::unordered_map<u64, TileShadowEdges2D> tile_shadow_edges_2d_;
    tilemap::TilemapWorlds* tilemap_worlds_ = nullptr;
    std::vector<Shadow2DLight> shadow_2d_lights_;
    /// Scratch: one mask's lights, in order (buildShadow2DGeometry).
    std::vector<Shadow2DLight> shadow_2d_mine_;
    /// How many casting lights the last collect could give no channel.
    u32 shadow_2d_unplaced_ = 0;
    /// The mask as a graph resource: the 2D shadow pass writes it, the scene reads it
    /// through a pinned sampler unit rather than a graph-bound one.
    /// One mask of the shadow channels: [0] carries channels 0 to 3, [1] channels 4 to 7 and exists only when a light holds one of those.
    struct Shadow2DMask {
        rg::ResourceId resource = rg::kNoResource;
        u32 textureId = 0;
        /// Interleaved (x, y, shadow, channel.rgba) — built on the CPU each frame, because
        /// the geometry is a function of where every light stands.
        std::vector<f32> vertices;
        BufferHandle vbo = BufferHandle::Invalid;
        u32 vboBytes = 0;
        /// What the vertices were built from (buildShadow2DGeometry): the shapes, their points, the samples a source takes, and
        /// this mask's lights in order with each one's floats in `vertices`. The same inputs build the same vertices, so a frame
        /// whose inputs match keeps them, and one where only some lights moved builds those lights alone.
        std::vector<ShadowRing2D> builtRings;
        std::vector<glm::vec2> builtPoints;
        std::vector<Shadow2DLight> builtLights;
        std::vector<std::pair<u32, u32>> builtRanges;
        u32 builtSamples = 0;
        bool built = false;
        /// The vertices stand in vbo as they are now, uploaded on this device generation.
        bool uploaded = false;
        u64 uploadedOn = 0;
        std::vector<f32> scratch;
    };
    Shadow2DMask shadow_2d_masks_[2];
    /// One array per target size a camera draws at, kept while some camera still draws at it (see prepareFrameScreen).
    struct FrameScreenArray {
        TextureHandle texture = TextureHandle::Invalid;
        u32 width = 0;
        u32 height = 0;
        u32 layers = 0;
        std::vector<FramebufferHandle> targets;
        u64 lastUsed = 0;
    };
    std::vector<FrameScreenArray> frame_screen_arrays_;
    /// The layer of the frame's screen array the scene's ambient occlusion goes into, when the chain has an occlusion effect and the
    /// scene draws a depth prepass (prepareFrameScreen); -1 otherwise.
    i32 screen_ao_layer_ = -1;
    /// This camera's scene is lit with that layer: its depth drawn alone first, the occlusion worked out from it, then its colour.
    /// Decided with the scene's passes, and only on the scene's plain path: a scene drawn in layers (glass, water, a depth fade)
    /// keeps the occlusion darkening the finished picture.
    bool screen_ao_lit_ = false;
    /// Which half of a scene drawn depth first the next drawScene draws (see screen_ao_lit_).
    enum class PrepassSplit : u8 { Both, DepthOnly, ColorOnly };
    PrepassSplit prepass_split_ = PrepassSplit::Both;
    /// This camera's array (index into frame_screen_arrays_), or -1 when it draws no screen layer.
    i32 frame_screen_ = -1;
    u64 frame_screen_clock_ = 0;
    /// The 2D masks the collects asked for: shadow lights (0, 1 or 2 masks) and whether any light has a cookie.
    u32 shadow_2d_wanted_ = 0;
    struct TextStore : RetainedTextStore, ecs::RegistrySystem {
        std::optional<bool> collected;
        void onEntityDestroyed(Entity entity) override { clear(entity.id()); }
        void onRegistryCleared() override { clearAll(); }
    };
    ecs::RegistryStoreSelection<TextStore> retained_text_;
    VertexLayoutHandle shadow_2d_layout_ = VertexLayoutHandle::Invalid;
    resource::ShaderHandle shadow_2d_shader_{};
    bool shadow_2d_shader_tried_ = false;

    /** @brief A light whose shape the frame draws, and the mask channel it owns. */
    struct Shape2DLight {
        /// The quad's four world corners, in the order the two triangles take them.
        glm::vec2 corners[4]{};
        /// The cookie itself — one draw per light, because each binds its own.
        u32 texture = 0;
        /// Its slot in the light array, which is what the channel is recorded against.
        u32 slot = 0;
    };

    std::vector<Shape2DLight> shape_2d_lights_;
    /// The shape mask as a graph resource, read through its own pinned sampler unit.
    rg::ResourceId shape_2d_resource_ = rg::kNoResource;
    bool shape_2d_wanted_ = false;
    u32 shape_2d_texture_id_ = 0;
    /// Interleaved (x, y, u, v, channel.rgba), six vertices per light.
    std::vector<f32> shape_2d_vertices_;
    BufferHandle shape_2d_vbo_ = BufferHandle::Invalid;
    u32 shape_2d_vbo_bytes_ = 0;
    VertexLayoutHandle shape_2d_layout_ = VertexLayoutHandle::Invalid;
    resource::ShaderHandle shape_2d_shader_{};
    bool shape_2d_shader_tried_ = false;

    /// One step of the 2D gather: which variant draws, what it reads and writes, and where its vertices are.
    struct Radiance2DPass {
        u32 variant = 0;                       ///< index into radiance_2d_shaders_
        std::vector<rg::ResourceId> reads;
        rg::ResourceId write = rg::kNoResource;
        u32 firstVertex = 0;
        u32 vertexCount = 0;
        const char* name = "";
        /// Writes a target the graph does not own and something reads after the frame: kept though no pass reads it now.
        bool keep = false;
    };
    std::vector<Radiance2DPass> radiance_2d_passes_;
    /// Scratch: what this frame's jump field is worked out from (see Radiance2DHistory::fieldOf).
    std::vector<f32> radiance_2d_field_of_;
    /// Glowing sprites drawn into the gather's scene after its walls and emitters: a run of vertices and the two pictures they read
    /// (the sprite's own, for where it is, and its material's emissive map), runs that share both merged.
    struct Radiance2DGlow {
        u32 firstVertex = 0;
        u32 vertexCount = 0;
        u32 picture = 0;
        u32 map = 0;
    };
    std::vector<Radiance2DGlow> radiance_2d_glows_;
    /// Every pass's vertices, uploaded once by the first: position (world for the scene, clip for the rest) and four numbers.
    std::vector<f32> radiance_2d_vertices_;
    std::vector<glm::vec2> radiance_2d_points_;   ///< scratch: one outline, then its triangles
    rg::ResourceId radiance_2d_light_ = rg::kNoResource;  ///< what a flat surface reads
    u32 radiance_2d_light_texture_ = 0;
    f32 radiance_2d_intensity_ = 0.0f;
    f32 radiance_2d_margin_ = 0.0f;
    /// The camera's view-projection with clip space shrunk by the margin: what the gather is drawn through.
    glm::mat4 radiance_2d_view_projection_{1.0f};
    bool radiance_2d_uploaded_ = false;
    BufferHandle radiance_2d_vbo_ = BufferHandle::Invalid;
    u32 radiance_2d_vbo_bytes_ = 0;
    VertexLayoutHandle radiance_2d_layout_ = VertexLayoutHandle::Invalid;
    resource::ShaderHandle radiance_2d_shaders_[6]{};
    /// A view's last gathered light, kept for the next frame's bounce: two targets in turn, the one written last and the
    /// view-projection it was drawn through, so a wall finds where it stood in it.
    struct Radiance2DHistory {
        Unique<Framebuffer> light[2];
        u32 latest = 0;
        bool valid = false;
        glm::mat4 viewProjection{1.0f};
        glm::dvec2 origin{0.0};
        /// The jumps' answer (each texel's nearest texel that holds anything), kept with what it was worked out from: where
        /// everything that fills the gather stands, through which view, at what size, on which device. A frame whose
        /// `fieldOf` is the same reads it instead of jumping again.
        Unique<Framebuffer> field;
        std::vector<f32> fieldOf;
        u64 fieldGeneration = 0;
        bool fieldValid = false;
    };
    std::unordered_map<u32, Radiance2DHistory> radiance_2d_history_;
    bool radiance_2d_shaders_tried_ = false;

    /// The atlas as a graph resource: the shadow pass writes it and the scene names
    /// it, which is what orders the two. Borrowed from the pool every other target
    /// comes from. kNoResource = no map this frame.
    rg::ResourceId shadow_resource_ = rg::kNoResource;
    /**
     * @brief One square of the atlas, and what fills it.
     *
     * @details Decided on the CPU: by the time the pass runs, where it draws and what
     *          it looks through are already answered, and all that is left is the draw.
     */
    struct ShadowView {
        glm::mat4 view_projection{1.0f};
        u32 x = 0;
        u32 y = 0;
        u32 size = 0;
        /// A sun's map: the way its rays travel, the lowest height a receiver can stand at and how far a shadow can reach, so a caster whose
        /// shadow falls outside the camera's view is not drawn into it.
        bool sun = false;
        glm::vec3 ray{0.0f, -1.0f, 0.0f};
        f32 floorY = 0.0f;
        f32 reachCap = 0.0f;
    };
    /// Whether a sun's map leaves out the casters whose shadow cannot reach the camera's view.
    bool shadow_receiver_cull_ = true;
    /// What the pass will draw, in atlas order. Empty = nothing asked for a map, and
    /// no pass is declared.
    std::vector<ShadowView> shadow_views_;
    /**
     * @brief The shadow pass's own transient buffers and draw list.
     *
     * @details Not the scene's. By the time the graph runs the pass, flush() has
     *          finalized and uploaded the scene's list, and the scene pass is still to
     *          come — a shadow collect through the same pool would overwrite the
     *          vertices the scene is about to draw from.
     */
    TransientBufferPool shadow_pool_;
    /**
     * @brief The motion pass's own buffers and draw list, for the same reason as the shadow pass's:
     *        the scene's list is finalized and uploaded before this one is collected.
     */
    TransientBufferPool velocity_pool_;
    DrawList velocity_list_;
    /// The editor's selection by view (setViewSelection), and this view's mask draws and target.
    std::unordered_map<u32, std::unordered_set<u32>> view_selection_;
    TransientBufferPool selection_pool_;
    DrawList selection_list_;
    Unique<Framebuffer> selection_fbo_;
    /// Collects the selected meshes of this view into selection_list_ (see setViewSelection).
    void collectSelection(ecs::Registry& registry);
    void executeSelectionPass();
    /// The mask target, imported into this frame's graph, or kNoResource when there is nothing to outline.
    rg::ResourceId declareSelectionMask();
    /// This frame's shift, kept from the collect so the pass draws through the camera the scene did.
    glm::vec2 velocity_jitter_{0.0f};
    /// Collects the meshes that moved by themselves since the last frame into velocity_list_.
    void collectMotion(ecs::Registry& registry);
    void executeMotionPass();
    /**
     * @brief The scene seen from straight above, depth only, around the camera — what stands over each place.
     *
     * @details Collected like a shadow map (the depth variant of every resident mesh) through a camera of its own, because
     *          what an effect asks of it is whether something is above a point, and a shadow map from the sun answers that for
     *          the sun's direction only. Its own buffers and list, for the same reason as the motion pass's.
     */
    void collectCover(ecs::Registry& registry);
    void executeCoverPass();
    TransientBufferPool cover_pool_;
    DrawList cover_list_;
    TransientBufferPool cover_mover_pool_{device_};
    DrawList cover_mover_list_;
    u64 cover_held_hash_ = 0;
    bool cover_held_trusted_ = false;
    u64 cover_held_inputs_ = 0;
    bool cover_held_valid_ = false;
    bool cover_held_uploaded_ = false;
    bool cover_movers_uploaded_ = false;
    u64 cover_lists_inputs_ = 0;
    bool cover_lists_valid_ = false;
    u64 cover_key_ = 0;
    bool cover_trusted_ = false;
    u64 cover_drawn_key_ = 0;
    bool cover_drawn_valid_ = false;
    u32 cover_drawn_target_ = 0;
    u32 cover_builds_ = 0;
    u32 cover_mover_collects_ = 0;
    u32 cover_draws_total_ = 0;
    u32 cover_kept_total_ = 0;
    bool cover_wanted_ = false;
    bool coverInputs(ecs::Registry& registry, u64& key, u64& heldKey, bool& heldVouched);
    u32 coverCommandCount() const { return cover_list_.commandCount() + cover_mover_list_.commandCount(); }
    BufferHandle cover_frame_ubo_ = BufferHandle::Invalid;
    glm::mat4 cover_view_projection_{1.0f};
    /// The shift the scene was drawn with, so a pass that borrows the frame's constants can hand them back as they were.
    glm::vec2 scene_jitter_{0.0f};
    glm::vec4 scene_raster_{0.0f};
    SceneDistanceFog scene_distance_fog_;
    glm::vec4 perspective_clip_planes_{0.0f};
    bool scene_clears_depth_ = false;
    u32 scene_open_depth_tested_draws_ = 0;
    /// Whether the opaque scene is drawn twice, depth alone first. See DrawList::DrawPass.
    bool depth_prepass_ = false;
    /// setSkyHorizon: up in xyz, weight in w (0 leaves the lights as authored), and the heights the sun sets between.
    glm::vec4 sky_horizon_{0.0f, 1.0f, 0.0f, 0.0f};
    glm::vec2 sky_horizon_range_{0.0f, 1.0f};
    /// Set while a preview is drawn: its collect takes no stand-in program (RenderFrameContext::exact_programs).
    bool exact_programs_ = false;
    bool probes_per_pixel_ = true;
    bool lighting_direct_ = false;
    f32 lod_distance_scale_ = 1.0f;
    /// One per view, kept across frames for the capacity. The whole pass is collected
    /// before any of it is drawn, so a view's commands have to outlive its collect.
    std::vector<DrawList> shadow_view_lists_;
    /// The atlas, kept from frame to frame so that a frame whose squares would draw what they already hold need not draw them:
    /// a still sun over a still scene, a lamp in a room. Pooled, it was any target of its size the graph had free that frame.
    Unique<Framebuffer> shadow_target_;
    /// What the atlas holds: the key collectShadowViews made the frame it was last drawn, and whether that drawing can be trusted
    /// to stand. Drawing it again or not is the only thing the key decides.
    u64 shadow_drawn_key_ = 0;
    bool shadow_drawn_valid_ = false;
    /// What this frame's pass will vouch for once it has drawn.
    u64 shadow_pending_key_ = 0;
    bool shadow_pending_trusted_ = false;
    /// The frame's own answer, from collectShadowViews to the pass that draws (or does not).
    bool shadow_reused_ = false;
    /// What the collect that made shadow_drawn_key_ read (shadowInputs), when every caster vouched for it: a frame whose inputs
    /// match need not collect at all, since the collect would come back with the key the atlas already holds.
    u64 shadow_drawn_inputs_ = 0;
    bool shadow_drawn_inputs_valid_ = false;
    u64 shadow_pending_inputs_ = 0;
    bool shadow_pending_inputs_valid_ = false;
    /// Frames the change audit found the inputs matching while the collect did not (render.shadow.inputsStale): a bug.
    u32 shadow_inputs_stale_ = 0;
    bool warned_shadow_inputs_ = false;
    /** @brief One number for what the shadow collect reads, or false when a caster cannot say. */
    bool shadowInputs(ecs::Registry& registry, u64& key, u64& heldKey, bool& heldVouched);
    TransientBufferPool shadow_mover_pool_{device_};
    std::vector<DrawList> shadow_mover_lists_;
    std::vector<u64> shadow_held_hash_;
    std::vector<u8> shadow_held_trusted_;
    u32 shadow_held_culled_ = 0;
    u64 shadow_held_inputs_ = 0;
    bool shadow_held_valid_ = false;
    bool shadow_held_uploaded_ = false;
    u64 shadow_lists_inputs_ = 0;
    bool shadow_lists_valid_ = false;
    u64 shadow_lists_key_ = 0;
    bool shadow_lists_trusted_ = false;
    std::unordered_map<u32, u64> shadow_texture_revisions_;
    u32 shadow_held_builds_ = 0;
    u32 shadow_mover_collects_ = 0;
    u32 shadow_lists_kept_ = 0;
    u32 shadow_held_stale_ = 0;
    bool warned_shadow_held_ = false;
    u32 shadow_casters_culled_ = 0;
    /// The maps and draws the atlas holds, from the frame that last drew it (render.shadow.heldTiles / heldDraws).
    u32 shadow_held_tiles_ = 0;
    u32 shadow_held_draws_ = 0;

    /// Square by square: what each view's square of the atlas holds (its key, from collectShadowViews: where it is, what it looks
    /// through, the draws and the records they read) and whether it can be trusted to stand, under the layout every square had when
    /// they were drawn (shadowLayout). A frame with that layout redraws only the squares whose key moved: one lamp's map, one face.
    std::vector<u64> shadow_tile_keys_;
    std::vector<u8> shadow_tile_held_;
    std::vector<u32> shadow_tile_draws_;
    u64 shadow_tile_layout_ = 0;
    bool shadow_tiles_known_ = false;
    /// This frame's: every view's key and trust, the layout, and which views draw.
    std::vector<u64> shadow_view_keys_;
    std::vector<u8> shadow_view_trusted_;
    std::vector<u8> shadow_view_redraw_;
    u64 shadow_layout_ = 0;
    /// Square passes still to run this frame, and whether the pool has been uploaded for them.
    u32 shadow_tile_passes_left_ = 0;
    bool shadow_pool_uploaded_ = false;
    u32 shadow_frame_tiles_ = 0, shadow_frame_draws_ = 0;
    u32 shadow_squares_kept_total_ = 0, shadow_squares_drawn_total_ = 0;
    /** @brief Draws one view's square into the open pass; counts it. */
    void drawShadowView(usize vi);
    /** @brief The squares a frame drew are now what the atlas holds (each pass that draws ends here). */
    void recordShadowTiles(bool all);
    /** @brief One square's own pass, when the others stand. */
    void executeShadowTile(usize vi);
    /// One FrameConstants buffer per view, grown to the busiest frame and never shrunk.
    /// A buffer write lands on the queue, not between two draws already recorded into
    /// an open pass — so what tells one view from another is which buffer is BOUND.
    std::vector<BufferHandle> shadow_frame_ubos_;
    /// Who owns which square of the atlas. Rebuilt every frame: a tile means
    /// nothing once the depths in it belong to a frame that is gone.
    ShadowAtlas shadow_atlas_{kShadowAtlasSize, kShadowCellSize};
    u32 shadow_atlas_size_ = kShadowAtlasSize;
    u32 shadow_cell_size_ = kShadowCellSize;
    u32 shadow_cascades_ = MAX_SHADOW_CASCADES;
    f32 shadow_distance_ = 0.0f;
    u32 shadow_2d_soft_samples_ = 16;
    ShadowPlanReport shadow_plan_;
    ShadowPlanReport previous_shadow_plan_;
    LightCapReport light_cap_;
    ViewLighting view_lighting_;
    bool scene_sky_available_ = false;
    /// The map's colour texture, handed to every mesh that receives it. 0 = none this frame.
    u32 shadow_texture_id_ = 0;
    /// The frame environment's reflection atlas, on the same terms. 0 = none this frame.
    u32 environment_texture_id_ = 0;
    /// Whether that environment is also the background this frame.
    bool draw_sky_ = false;
    /// The far-plane quad's program, compiled on first use.
    u32 sky_texture_id_ = 0;
    /// The atlas variant, then the panorama one; each compiled when first drawn.
    u32 sky_programs_[2] = {};
    bool sky_compiled_[2] = {};
    /// Emits the background quad when an environment asked to be seen behind the scene.
    void collectSky(RenderCollectContext& ctx);

    /// Borrowed from the UI system for the frame (see setScreenDomain).
    Shared<const ecs::UIRenderData> ui_data_;
    const std::unordered_set<u32>* screen_domain_ = nullptr;
    const std::unordered_map<u32, i32>* ui_tree_layers_ = nullptr;
    bool overlay_active_ = false;
    bool retained_text_collected_ = false;
    /// The overlay's own pool and list, traded with pool_ and draw_list_ for the pass (beginScreenOverlay to endScreenOverlay) so
    /// that what one pass built survives the cameras of the next frame: everything that submits writes pool_ and draw_list_.
    /// Made by the first overlay a frame opens, so a frame that never opens one holds neither.
    struct OverlayHold {
        explicit OverlayHold(GfxDevice& device) : pool(device) {}
        TransientBufferPool pool;
        DrawList list;
    };
    std::unique_ptr<OverlayHold> overlay_hold_;
    bool overlay_swapped_ = false;
    /// This pass draws what the overlay holds (keepScreenOverlay said so); nothing is collected, finalized or uploaded.
    bool overlay_kept_ = false;
    /// Opened and not yet told whether it is kept: the first collect empties the list it will build.
    bool overlay_reset_pending_ = false;
    /// The overlay holds a finished pass, built from overlay_key_ at overlay_tick_ and journal row overlay_journal_.
    bool overlay_valid_ = false;
    u64 overlay_key_ = 0;
    u32 overlay_tick_ = 0;
    double overlay_journal_ = -1;
    u64 overlay_pending_key_ = 0;
    u32 overlay_pending_tick_ = 0;
    double overlay_pending_journal_ = -1;
    /// The registry the journal is watched on (its identity) and the reader it gave.
    u64 overlay_watched_ = 0;
    u32 overlay_reader_ = 0;
    /// Passes opened this frame: a second (an effect splitting the layers) is never held.
    u32 overlay_passes_ = 0;
    /// The change audit: what the last built pass held, and whether this build is one keepScreenOverlay would have held.
    u64 overlay_content_ = 0;
    bool overlay_would_keep_ = false;
    u32 overlay_stale_ = 0;
    bool warned_overlay_stale_ = false;
    u32 overlay_kept_total_ = 0;
    u32 overlay_why_ = 0;
    void swapOverlayIn();
    void swapOverlayOut();
    void resetOverlayContents();
    u64 overlayInputs(ecs::Registry& registry, bool whole) const;
    bool overlayRegistryMoved(ecs::Registry& registry);

    /// One screen root's share of the overlay, held as the whole overlay is: built when something under that root (or the
    /// pass's inputs) moved, drawn from what it holds otherwise, and drawn after the roots before it. A pass is built in
    /// segments only while nothing the host adds itself, no effect and no second pass stand in the way (keepScreenOverlay).
    struct OverlaySegment {
        u32 root = 0;
        std::unique_ptr<OverlayHold> hold;
        bool valid = false;
        bool dirty = true;
        bool wouldKeep = false;
        u64 domain = 0;
        u64 content = 0;
    };
    const std::vector<u32>* screen_roots_ = nullptr;
    const std::vector<u32>* screen_root_by_index_ = nullptr;
    std::vector<OverlaySegment> segments_;
    /// This pass is built in segments.
    bool overlay_segmented_ = false;
    /// The pass before this one was built in segments, read at segments_tick_ / segments_journal_ with inputs segments_key_:
    /// a segment unchanged since then still stands. Any pass built otherwise leaves every segment to be built again.
    bool segments_trusted_ = false;
    u64 segments_key_ = 0;
    /// The inputs every segment shares, as the last segmented pass read them, and which of them had moved (render.overlay.inputs).
    u64 segments_shared_[4] = {0, 0, 0, 0};
    u32 overlay_inputs_moved_ = 0;
    u32 segments_tick_ = 0;
    double segments_journal_ = -1;
    /// Roots whose segments drew out of the order one list would (or read the screen's colour): one list until they change.
    bool segments_refused_ = false;
    u64 segments_refused_roots_ = 0;
    u32 overlay_segments_rebuilt_ = 0;
    /// How many segments the last pass that built any built (render.overlay.rebuiltLast): one root changed, one rebuilt.
    u32 overlay_rebuilt_last_ = 0;
    ecs::Registry* overlay_registry_ = nullptr;
    u32 screenRootAt(u32 entity) const;
    u64 screenRootsHash() const;
    bool keepSegments(ecs::Registry& registry);
    void segmentIn(OverlaySegment& segment);
    void segmentOut(OverlaySegment& segment);
    void collectScreenOverlayInto(ecs::Registry& registry, u32 onlyRoot);
    void endSegmentedOverlay(RenderTargetManager::Handle target);
    glm::mat4 overlay_projection_{1.0f};
    i32 overlay_vp_x_ = 0, overlay_vp_y_ = 0;
    u32 overlay_vp_w_ = 0, overlay_vp_h_ = 0;
    u32 overlay_effect_ = 0;
    TextureHandle overlay_grab_ = TextureHandle::Invalid;
    Unique<Framebuffer> overlay_backdrop_;
    u32 overlay_grab_w_ = 0, overlay_grab_h_ = 0;
    bool grabOverlayBackdrop(FramebufferHandle source);
    void executeOverlayGraph();
    void releaseOverlayBackdrop();

    /// buildSpriteMasks scratch, reused across cameras/frames.
    std::vector<ResolvedMask> sprite_mask_scratch_;
    std::vector<Entity> mask_entities_scratch_;
    // processMasks scratch, reused across cameras/frames.
    std::vector<Entity> mask_scissor_scratch_;
    std::vector<Entity> mask_stencil_scratch_;
    std::vector<Entity> mask_root_scratch_;
    std::vector<std::pair<Entity, ScissorRect>> mask_scissor_walk_scratch_;
    std::vector<ClipConstants> mask_soft_walk_scratch_;
    std::vector<std::pair<Entity, i32>> mask_stencil_walk_scratch_;
    std::unordered_set<u32> mask_set_scratch_;
    std::unordered_set<u32> stencil_set_scratch_;
};

}  // namespace esengine
