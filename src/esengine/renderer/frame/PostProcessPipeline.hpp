// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PostProcessPipeline.hpp
 * @brief   Post-processing effects pipeline.
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../store/LightConstants.hpp"
#include "../../core/Types.hpp"
#include "../../resource/Handle.hpp"
#include "../../math/Math.hpp"
#include "../rhi/Framebuffer.hpp"
#include "../graph/RenderGraph.hpp"
#include "../store/HdrFormat.hpp"
#include "./FrameConstants.hpp"

#include <glm/glm.hpp>
#include <algorithm>
#include <functional>
#include <cmath>
#include <string>
#include <vector>
#include <unordered_map>
#include <memory>

namespace esengine {

class GfxDevice;
class RenderContext;
class Shader;
class VoxelGI;
class DynamicGI;

namespace resource {
    class ResourceManager;
}

/** @brief The output transform of the last pass, after effects and before the OETF; None by default. */
enum class OutputTransform : u8 {
    None = 0,  ///< Encode only. Values above 1 clip, which is what LDR content means.
    ACES = 1,  ///< Narkowicz ACES filmic curve, for a scene that carries HDR radiance.
    Neutral = 2,  ///< Khronos PBR Neutral: hue and saturation survive, highlights roll off.
};

/**
 * @brief Post-processing pass configuration
 */
struct PostProcessPass {
    std::string name;
    resource::ShaderHandle shader;
    bool enabled = true;
    std::unordered_map<std::string, f32> floatUniforms;
    std::unordered_map<std::string, glm::vec4> vec4Uniforms;
    /// Effect textures by sampler name, bound at reflected units (raw passes: in order after input and scene).
    std::vector<std::pair<std::string, u32>> textureUniforms;

    /// Set by the chain when the pass keeps its output for the next frame (its
    /// shader declares `u_history`); the pass then reads the previous frame there.
    bool temporal = false;
    /// Set instead of `temporal` when the shader declares `u_feedback`: the pass keeps
    /// its own last output without shifting the picture, and reads it there. An
    /// auto-exposure's adapted value is remembered this way.
    bool feedback = false;
    /// Which remembered state the pass uses, resolved when the chain is declared.
    u64 historyKey = 0;

    /// Fraction of the chain's size this pass draws at; the pass consuming it
    /// upsamples. The graph resolves the fraction, and u_viewport still reports
    /// the CANVAS, so a fractional pass must read its extent off its texture.
    f32 scale = 1.0f;

    /// Set on every pass of a multi-pass effect after its first: unit 1 then
    /// reads the input that effect started from, not this pass's own input. False
    /// starts an effect, so a single-pass effect sees the chain as it reached it.
    bool continuesEffect = false;

    /// What this pass reads from passes earlier in its own effect: a texture param named `u_pass_<name>` is the output
    /// of the pass called <name> (a bloom's upsample adds the downsample of its own size back). Resolved by the chain
    /// each frame, which also keeps those targets alive until this pass has run.
    std::vector<std::pair<std::string, rg::ResourceId>> earlierInputs;

    /// A compute pass (see PostProcessPipeline::addComputePass): the program, which floats its params block holds, in
    /// order, and the workgroup the shader declares. Invalid for every pass that draws.
    ComputeHandle compute = ComputeHandle::Invalid;
    bool isCompute = false;
    bool usesComputeDepth = false;
    /// A pass the engine implements itself, in compute passes of its own (see VoxelGI): its name, empty for every other pass.
    std::string nativeKind;
    std::vector<std::string> computeParams;
    u32 workgroupX = 8;
    u32 workgroupY = 8;

    /// #pragma-param shaders: the pass's packed MaterialConstants payload +
    /// its UBO (binding 1) — the same reflected block a material would use.
    /// Rebuilt from float/vec4Uniforms over the layout defaults when dirty.
    std::vector<u8> paramBytes;
    BufferHandle paramUbo = BufferHandle::Invalid;
    /// The same params with the sky geometry output selected, for consecutive fog effects.
    BufferHandle skyGeometryUbo = BufferHandle::Invalid;
    /** @brief The size paramUbo was made with: what lets the next chain's pass of the same size take it over. */
    u32 paramUboBytes = 0;
    bool paramDirty = true;

    /// Two programs that together stand for this one and the present's output curve where it is the last of the chain: the pass itself, putting
    /// out what the display shows, and the table of colours it reads that off (see setPassDisplay). Empty, or both.
    std::vector<PostProcessPass> display;
};

/** @brief Scene capture and effect chains, declared to a RenderGraph. */
class PostProcessPipeline {
public:
    /**
     * @brief Builds a pipeline that declares its chains onto the FRAME's graph.
     *
     * @details A chain is not a graph of its own: the frame declares the scene
     *          and the effects that read it to one graph and executes it once,
     *          so every pass a frame runs is stated in one place.
     */
    PostProcessPipeline(GfxDevice& device, RenderContext& context,
                        resource::ResourceManager& resourceManager, rg::RenderGraph& graph);

    /**
     * @brief Builds one with no frame behind it; it gets a graph of its own.
     *
     * @details The fallback path in the bindings, for a pipeline that exists
     *          without a RenderFrame having made one.
     */
    PostProcessPipeline(GfxDevice& device, RenderContext& context,
                        resource::ResourceManager& resourceManager);
    ~PostProcessPipeline();

    PostProcessPipeline(const PostProcessPipeline&) = delete;
    PostProcessPipeline& operator=(const PostProcessPipeline&) = delete;

    /**
     * @brief Initializes the pipeline with given dimensions
     */
    void init(u32 width, u32 height);

    /**
     * @brief Shuts down and releases resources
     */
    void shutdown();

    /**
     * @brief Resizes the framebuffers
     */
    void resize(u32 width, u32 height);

    /**
     * @brief Adds a post-processing pass
     * @param name Unique name for the pass
     * @param shader Shader handle for the effect
     * @return Index of the added pass
     */
    u32 addPass(const std::string& name, resource::ShaderHandle shader);
    /**
     * @brief Add a compute pass over the image (WebGPU only; otherwise skipped).
     * @details Group 0: input, rgba16float output, params as f32s, size vec4, depth, linear sampler; dispatched in
     * workgroupX x workgroupY groups. @return The pass index.
     */
    u32 addComputePass(const std::string& name, const std::string& wgsl, const std::vector<std::string>& params,
                       u32 workgroupX, u32 workgroupY);
    /**
     * @brief Adds a pass the engine implements itself: "voxelGI" (see VoxelGI). Its parameters are set like any pass's, by name.
     * @details Needs a device with a compute stage; elsewhere the pass is left out of the chain.
     */
    u32 addNativePass(const std::string& name, const std::string& kind);
    /// Whether passes added with addComputePass run on this device.
    bool supportsCompute() const;
    /// The project's multisampling request; 1 = off. Clamped by the device.
    void setRequestedSamples(u32 samples);
    /// What the scene target is actually created with: the request after the
    /// device's ceiling. The two silently differing is how a project ships at 1x
    /// believing it asked for 8.
    u32 sceneSamples() const { return scene_samples_; }
    /// What was asked for, before the ceiling.
    u32 requestedSamples() const { return requested_samples_; }
    /// Draw @p passName at @p scale of the chain size (clamped to (0, 1]).
    void setPassScale(const std::string& passName, f32 scale);
    /// Mark @p passName as a later pass of the effect the pass before it began.
    void setPassContinuesEffect(const std::string& passName);
    /**
     * @brief How @p passName is drawn where it is the last pass and the present would add nothing but its curve.
     *
     * @p table draws every colour, through the pass's own grade, the view's exposure, the output curve and the display's encoding, into a
     * 32x32x32 table laid out as the display LUT is; @p shader draws the pass, its last colour read off it (`u_pass_colorTable`). The present
     * is then a copy. The pass's params go to both.
     */
    void setPassDisplay(const std::string& passName, resource::ShaderHandle shader, resource::ShaderHandle table);




    /**
     * @brief Sets a float uniform for a pass
     */
    void setPassUniformFloat(const std::string& passName, const std::string& uniform, f32 value);
    bool setPassUniformFloats(const std::string& passName, const std::string& names, const f32* values, u32 count);

    /**
     * @brief Binds a texture to a pass's sampler uniform (unit 2 upward, in
     *        registration order). Replaces an existing binding of the same name.
     */
    void setPassTexture(const std::string& passName, const std::string& uniform, u32 glTextureId);

    /**
     * @brief Sets a vec4 uniform for a pass
     */
    void setPassUniformVec4(const std::string& passName, const std::string& uniform, const glm::vec4& value);

    /**
     * @brief Gets the pass count
     */
    u32 getPassCount() const { return static_cast<u32>(passes_.size()); }
    bool supportsLogarithmicSceneDepth() const;

    /**
     * @brief Gets a pass by index
     */
    const PostProcessPass* getPass(u32 index) const;

    /**
     * @brief Gets a pass by name
     */
    const PostProcessPass* getPass(const std::string& name) const;

    /**
     * @brief Begins rendering to the pipeline
     * @details Binds the input framebuffer. Render scene content after this.
     *          @p clearColor (RGBA) colors the capture's load-op clear — the
     *          camera background; null = opaque black.
     */
    void begin(const f32* clearColor = nullptr);

    /** The graph resource the scene is captured into, for the frame to declare
     *  its scene pass against. kNoResource when no capture is open. */
    rg::ResourceId sceneResource() const { return inFrame_ ? sceneResource_ : rg::kNoResource; }
    /** @brief The editor's selection mask for this chain (RenderFrame::declareSelectionMask): outlined after the last pass. */
    void setSelectionMask(rg::ResourceId mask) { selectionMask_ = mask; }

    /**
     * @brief What this camera draws on its full-resolution layers, drawn after the chain (RenderFrame::setFullResolutionLayers).
     *
     * @details @p prepare sets the camera's constants (its view without the temporal shift) and is called before the scene's
     *          depth is laid into the picture; @p draw submits the list into it. @p dependencies are what the draws read that the
     *          graph must keep alive (the shadow atlas). Set before declareChain, for that camera only.
     */
    void setFullResolutionDraw(std::function<void()> prepare, std::function<void()> draw, std::vector<rg::ResourceId> dependencies) {
        fullResolutionPrepare_ = std::move(prepare);
        fullResolutionDraw_ = std::move(draw);
        fullResolutionDependencies_ = std::move(dependencies);
    }
    /** @brief The selection's outline over what the bound target holds, from its `mask`. Blended over; the caller sets the viewport. */
    void drawSelectionOutline(TextureHandle mask);
    /** @brief The selection mask's ground, into the bound mask target: the scene's `depth` in g, nothing covered. */
    void drawSelectionGround(TextureHandle depth);

    /** Declares this camera's chain onto the frame's graph. The frame runs it. */
    void declareChain(bool sceneAlphaIsCoverage);
    /** Closes the capture once the graph has run it. */
    void chainDone();

    /** @brief Whether an effect declares `u_history`, which keeps its output and jitters the frame. */
    bool temporalActive();

    /**
     * @brief Whether an enabled pass that keeps no history reads the previous camera (`u_prevViewProjection0`).
     *
     * @details Motion blur is one: it needs to know where each pixel was a frame ago, and nothing else of the
     *          temporal machinery — no history, and above all no sub-pixel shift, which would shake a picture
     *          nothing resolves. The frame then follows the camera with @ref trackView.
     */
    bool cameraMotionWanted();

    /// The shape of the copy of the opaque scene a refractive surface reads: the chain's own, bilinear.
    rg::TargetDesc grabTarget() const { return chainTarget(/*withDepth=*/false); }

    /// Copies what is bound at unit 0 (the scene, as the pass before drew it) into the target being drawn. No exposure, no curve, no
    /// encode: a copy, with the alpha set to a marker (0.5) a shader can tell from the white a texture param falls back to — unless
    /// @p marked is false, for a copy that stands in for the scene itself (kept aside and put back): its alpha is coverage, and is kept.
    void grabScene(bool marked = true);

    /// Whether this device can hold the distances a depth copy is made of: a float target. Without one a surface that measures
    /// the water in front of what is behind it gets no depth and falls back to a fixed column.
    bool canGrabDepth();
    /// The shape of the copy of the opaque scene's depth: how far each pixel is from the eye, in the red channel of a float target.
    rg::TargetDesc grabDepthTarget() {
        rg::TargetDesc desc = chainTarget(/*withDepth=*/false);
        desc.format = GfxPixelFormat::RGBA16F;
        return desc;
    }
    /// Draws, into the target being drawn, the distance to the opaque scene at every pixel (the scene's depth, read at its unit).
    void grabDepth(bool colourHasCoverage = false);
    /// Draws, into the target being drawn (the occlusion grid, OcclusionView::kSize a side), the farthest depth of @p sceneDepth
    /// under each of its texels, 24 bits packed into RGB and rounded up (see RenderFrame's depth occlusion).
    void reduceOcclusionDepth(TextureHandle sceneDepth);

    /**
     * @brief Whether to clear the scene to zero so alpha is geometry coverage, for a sky composited under it.
     * @details Requested by `u_sceneCoverage` unless the pass keeps the scene background.
     */
    bool sceneCoverageWanted(bool alreadyTransparent = false);

    /// Whether the chain holds a screen-space occlusion effect (SSAO or GTAO) that runs this frame: what RenderFrame lights the scene
    /// with, in place of darkening the finished picture with it.
    bool lightingAOWanted() const { return lightingAOEffect() >= 0; }
    /**
     * @brief Declares the occlusion effect's passes between the scene's depth and its colour, the last of them drawing the occlusion
     *        alone, at full size, into @p layer (a layer of the frame's screen array) for the lit shaders to read.
     * @details @p declareDepth is called first, to declare the pass that draws the scene's depth (the passes here read it). The chain
     *          then skips the effect this frame. False, and nothing declared, when the chain has no such effect to run.
     */
    bool declareLightingAO(rg::ResourceId scene, rg::ResourceId layer, const std::function<void()>& declareDepth);

    /// Selects the view for feedback passes that do not read the camera's previous matrix.
    void selectView(u64 key);
    /// Whose views the ones selected from here on are, the id forgetCamera() is told.
    void setCamera(u32 camera) { camera_ = camera; }
    /// Drops what every view of @p camera remembers.
    void forgetCamera(u32 camera);
    /// Drops the pictures of views nobody drew for a while: a camera's old target, whose view is another than its new one's.
    /// Told once for every frame that drew.
    void ageViews();
    /// A frame begins. The pool is keyed by shape, so once the screen has another size what it holds at the old one is let go: at
    /// the second frame, for one frame at another size is a camera drawn into a picture of its own, and the next is the screen's again.
    void settleSize();
    /// The renderer's frame number, shared by all views that render in it.
    void setRenderFrame(u64 frame) { renderFrame_ = frame; }

    /// Records this frame's camera as the view @p key's current one, and last frame's as its previous. No shift.
    void trackView(const glm::mat4& viewProjection, u64 key);

    /**
     * @brief Whether an enabled pass reads how far each moving surface travelled (`u_velocity`).
     *
     * @details The frame then draws its moving meshes a second time into a target of its own, so a
     *          temporal effect can follow an object by its own displacement instead of the camera's.
     */
    bool velocityWanted();

    /// What a temporal view would be given by its NEXT begin: the sub-pixel shift and last frame's camera.
    struct TemporalView {
        glm::vec2 jitter{0.0f};
        glm::mat4 previous{1.0f};
        /// The shift the previous frame was drawn with.
        glm::vec2 previousJitter{0.0f};
    };
    /// Read before the scene is drawn, because the motion pass is collected with the scene and the shift
    /// is only applied when it is drawn. Changes nothing: beginTemporalView still takes the same step.
    TemporalView peekTemporalView(const glm::mat4& viewProjection, u64 key) const;

    /**
     * @brief The motion pass's target for this frame, declared in the graph (kNoResource when it cannot be made).
     *
     * @details RGBA32F: xy = how far the surface moved in uv, z = its window depth, w = 1 where something wrote.
     *          Depth in a float because the reader compares it with the scene's, and a half cannot tell two
     *          surfaces apart near the far plane.
     */
    rg::ResourceId declareVelocity();

    /**
     * @brief Whether an enabled pass reads what stands over each place (`u_rainCover`).
     *
     * @details The frame then draws the scene from straight above, depth only, around the camera: a map of the highest
     *          surface at each spot, so an effect can tell open ground from ground under an awning.
     */
    bool coverWanted();
    /// How far from the camera, in world units, that map reaches each way (the effect's `u_shelterRange`).
    f32 coverRange();
    /// The bias the drawing effect reads the map with (its u_shelterBias), for a pass that only borrows the map.
    f32 coverBias();
    /// The map's target for this frame, declared in the graph (kNoResource when it cannot be made).
    rg::ResourceId declareCover(u32 size);
    /// The matrix the map was drawn through, for the effect to put a world point in it.
    void setCoverMatrix(const glm::mat4& viewProjection) { cover_matrix_ = viewProjection; cover_last_matrix_ = viewProjection; }
    u32 coverTargetId() const { return cover_serial_; }
    /// The cover map was drawn into its target now, on this device.
    void coverDrawn();
    /**
     * @brief The overhead cover map as the last frame left it, for what reads it outside the chain (falling rain, drawn in the scene):
     *        its colour texture, its side in texels and the matrix it was drawn through. False when no frame has drawn one, or the
     *        target was made again since (a new size) or its device rebuilt (a loss) and it holds nothing yet: a reader that took
     *        the blank target for the map would take every place for a roof.
     */
    bool lastCover(glm::mat4& viewProjection, u32& texture, u32& size) const {
        if (!cover_fbo_ || cover_last_serial_ != cover_serial_ || !cover_drawn_.current()) return false;
        viewProjection = cover_last_matrix_;
        texture = static_cast<u32>(cover_fbo_->getColorAttachment());
        size = cover_fbo_->getWidth();
        return true;
    }

    /** @brief Whether the scene writes a surface attachment, because some effect declares `#pragma gbuffer`. */
    SceneDistanceFog sceneDistanceFog() const;
    /** @brief Whether the chain opens with a height fog the scene's own shaders draw instead at the level in force (u_sceneFog): flat, no marched light. */
    bool sceneHeightFogPossible() const;
    /** @brief That fog resolved for them as createHeightFog resolves it; zero intensity where this frame's cannot be. */
    std::pair<SceneDistanceFog, SceneHeightFog> sceneHeightFog(const LightConstants& lights, const glm::vec4& camera,
                                                               const glm::dvec3& renderOrigin, bool linear, bool backdropDrawn) const;
    /** @brief Whether it also fogs what lies behind everything. */
    bool sceneHeightFogOnSky() const;
    /** @brief Its density at the base height times its most opacity, the falloff, and that height in the world. */
    glm::dvec3 sceneHeightFogAir() const;
    void setSceneDistanceFogApplied(bool applied) { scene_distance_fog_applied_ = applied; }

    bool sceneHasGBuffer() const { return inFrame_ && scene_gbuffer_; }

    /**
     * @brief The frame's environment atlas, for an effect that reflects it (`u_environment`).
     *
     * @details Handed over by the frame that bound it for the scene: the same atlas the meshes
     *          reflect, so a reflection an effect adds where the scene's own ray found nothing is the
     *          sky the surface already shows. 0 = none this frame.
     */
    void setEnvironmentTexture(u32 glTextureId) { environment_texture_ = glTextureId; }

    /**
     * @brief The frame's shadow atlas, for an effect that asks whether a point of air is in the sun (`#pragma lights`).
     *
     * @details The atlas is a graph resource the scene pass names as a dependency; an effect that reads it names it
     *          too, or the graph would hand it back to the pool before the effect ran. 0 / kNoResource = no map.
     */
    void setShadowAtlas(u32 glTextureId, rg::ResourceId resource) {
        shadow_texture_ = glTextureId;
        shadow_resource_ = resource;
    }

    /**
     * @brief Starts a frame of the temporal view @p key, and answers how far to shift it.
     *
     * @param key Names the view whose history this is — two cameras must not
     *        blend into one history. 0 for the screen.
     * @return The shift in clip-square units, to hand to the camera constants.
     */
    glm::vec2 beginTemporalView(const glm::mat4& viewProjection, u64 key);

    /**
     * @brief Checks if pipeline is initialized
     */
    bool isInitialized() const { return initialized_; }

    /**
     * @brief Whether the scene goes through the graph or straight to the surface.
     *
     * @details Effects to run, the linear pipeline, an output transform, a display LUT or a scaling present engage it. One predicate, because
     *          everyone asks at both ends of a frame and a capture opened but never resolved is one edit away.
     */
    bool isEngaged() const {
        // `initialized_` leads, and that is load-bearing: init refuses when the
        // blit shader will not compile, so a chain that cannot present degrades
        // to drawing straight at the surface rather than to a black frame.
        const bool displayPass = !compositesToScreen() && (linear_output_ || output_transform_ != OutputTransform::None
                                                          || displayLutActive() || view_exposure_ != 0.0f);
        return initialized_ && ((!bypass_ && !passes_.empty()) || displayPass
                                || presentScales() || present_required_ || compute_needs_depth_ || selection_wanted_);
    }

    /** @brief Whether the chain size differs from its output rect, which needs a scaling blit. */
    bool presentScales() const {
        return output_vp_w_ > 0 && output_vp_h_ > 0
            && (output_vp_w_ != width_ || output_vp_h_ != height_);
    }

    /** @brief The frame needs a present even at 1x (letterbox versus split-screen). */
    /// A compute pass reads the scene's depth, which only a scene drawn into a target of the graph's has.
    void setComputeNeedsDepth(bool needs) { compute_needs_depth_ = needs; }
    void setPresentRequired(bool required) { present_required_ = required; }
    /// The picture is pixel art: a stretch by a factor that is not whole averages the texels each screen pixel covers, so
    /// every texel stays a square with a one-pixel edge, where the default sharpening filter softens it over several.
    void setPresentPixelArt(bool pixelArt) { present_pixel_art_ = pixelArt; }
    /** @brief An editor selection is outlined this frame: a screen effect, so the scene is drawn where its depth can be read. */
    void setSelectionWanted(bool wanted) { selection_wanted_ = wanted; }

    /** @brief This camera keeps the colour below, compositing by coverage (cameras that do not clear colour). */
    void setPresentOver(bool over) { present_over_ = over; }
    bool presentsOver() const { return present_over_; }

    void setBackgroundSky(bool drawn) { background_sky_ = drawn; }

    /** @brief Whether the present is a whole-multiple upscale, which copies without filtering. */
    /// A present that stretches the chain's picture over a bigger rect by a factor that is not a whole number: where a
    /// bilinear copy would blur it, and the blit resamples with a sharper filter instead.
    bool presentUpscales() const {
        return presentScales() && width_ > 0 && height_ > 0 && !presentIsWholeMultiple() && !tsr_resolved_
            && (output_vp_w_ > width_ || output_vp_h_ > height_);
    }

    /// Whether the chain's temporal pass this frame already made the picture the size of the output (a temporal upscale), so the
    /// present has nothing left to stretch.
    bool tsr_resolved_ = false;

    bool presentIsWholeMultiple() const {
        if (!presentScales() || width_ == 0 || height_ == 0) return false;
        if (output_vp_w_ % width_ || output_vp_h_ % height_) return false;
        return output_vp_w_ / width_ == output_vp_h_ / height_;
    }

    /** @brief Skip authored effects only; encode, output transform and scaling still run. */
    void setBypass(bool bypass) { bypass_ = bypass; }

    /**
     * @brief Linear-light mode: sRGB-format intermediates (hardware linear
     *        blending) and an always-engaged capture+blit whose final pass
     *        carries the linear->sRGB encode. Overrides bypass.
     */
    void setLinearOutput(bool linear) { linear_output_ = linear; }

    /**
     * @brief What this frame's intermediates were asked to be and allowed to be.
     *
     * @details The committed decision, not a re-derivation: an editor explaining
     *          why a linear project is running at 8-bit has to agree with the
     *          targets the frame actually made.
     */
    const HdrFormatDecision& hdrFormat() const { return frame_format_; }

    /** @brief Whether the scene target needs depth, to save its memory when no depth layer uses it. */
    void setSceneNeedsDepth(bool needs) { scene_needs_depth_ = needs; }
    bool linearOutput() const { return linear_output_; }

    /**
     * @brief The curve the final pass applies to scene values.
     *
     * @details Costs nothing when the chain is already engaged — the blit was
     *          always going to run — so this is a variant of that shader rather
     *          than a pass of its own.
     */
    void setOutputTransform(OutputTransform transform) { output_transform_ = transform; }
    /**
     * @brief A 32^3 LUT (1024x32 strip) applied in the final pass after the transfer function; dropped by
     * clearPasses. @param glTexture 0 for none. @param amount 0..1.
     */
    void setDisplayLut(u32 glTexture, f32 amount) {
        display_lut_texture_ = glTexture;
        display_lut_amount_ = std::isfinite(amount) ? std::clamp(amount, 0.0f, 1.0f) : 0.0f;
    }
    bool displayLutActive() const { return display_lut_texture_ != 0 && display_lut_amount_ > 0.0f; }
    /// The editor view's exposure in stops, applied by the blit. Engages the blit when
    /// non-zero, since only the blit carries it; the value rides the frame's time block.
    void setViewExposure(f32 ev);
    OutputTransform outputTransform() const { return output_transform_; }

    /**
     * @brief Checks if bypass mode is enabled
     */
    /**
     * @brief Clears all passes
     */
    void clearPasses();

    /**
     * @brief Sets the output target for the final blit (Default = screen)
     */
    void setOutputTarget(FramebufferHandle target);

    /**
     * @brief Sets the output viewport for the final blit
     */
    void setOutputViewport(u32 x, u32 y, u32 w, u32 h);

    /**
     * @brief Begins screen-level capture (all camera output goes into screen FBO)
     */
    void beginScreenCapture(u32 width, u32 height);

    /**
     * @brief Ends screen-level capture
     */
    void endScreenCapture();

    /**
     * @brief Executes screen-level post-process passes on captured output
     */
    void executeScreenPasses();

    /**
     * @brief Adds a screen-level post-process pass
     */
    u32 addScreenPass(const std::string& name, resource::ShaderHandle shader);

    /**
     * @brief Clears all screen-level passes
     */
    void clearScreenPasses();

    /**
     * @brief Sets a float uniform for a screen-level pass
     */
    void setScreenPassUniformFloat(const std::string& passName, const std::string& uniform, f32 value);

    /**
     * @brief Sets a vec4 uniform for a screen-level pass
     */
    void setScreenPassUniformVec4(const std::string& passName, const std::string& uniform, const glm::vec4& value);

    /**
     * @brief Gets the screen pass count
     */
    u32 getScreenPassCount() const { return static_cast<u32>(screenPasses_.size()); }

    /**
     * @brief Checks if screen capture is active
     */
    bool isScreenCaptureActive() const { return screenCaptureActive_; }

    /** @brief The surface the scene is currently rendering into: its per-camera
     *         capture, the screen composition surface, or the default target.
     *         The main-pass load-op clear must
     *         land HERE — rebinding the default target mid-capture breaks the stack. */
    FramebufferHandle currentSceneFBO() const;
    /**
     * @brief Say whether the camera clears its picture to an opaque colour: before the capture is bound for it, and before anything is drawn there.
     *
     * A capture opened by begin() alone does not know it. One in a format with no alpha (scenePacked) is opened again with one where the
     * picture's own alpha is to be read: laid over another camera's, or handed to a page that shows through.
     */
    void settleSceneFormat(bool opaqueClear);

    /**
     * @brief Draw pass `passName` once into an RGBA8 target with `u_skyCapture` = 1 and read it back (a sky
     * panorama). A new request replaces one in flight; empty cancels.
     */
    void requestSkyCapture(const std::string& passName, u32 width, u32 height);
    /** @brief Draws the texture on unit 0 into the bound target as RGBM over 8 (alpha 0 kept for nothing drawn): a probe
     *         capture's face, packed for an 8-bit readback. Called inside a graph pass that reads that texture. */
    void encodeRgbm();
    /** @brief 0 = not yet, 1 = the pixels are ready (skyCapturePixels), 2 = none was asked for or it failed. Issues the
     *         readback itself once the capture has been drawn, so call it between frames, never inside one. */
    i32 pollSkyCapture();
    /** @brief The captured pixels, RGBA8, rows bottom-up as every readback lands. Valid after poll answered 1. */
    const std::vector<u8>& skyCapturePixels() const { return sky_capture_.pixels; }

    /**
     * @brief The sky that casts the sun's cloud shadow this frame, how far its map reaches each way in kilometres, and how many world
     *        units its kilometre is (its own `u_unitsPerKm` where it says, as Sky Atmosphere does; 0 where it leaves it to the project).
     * @details A pass whose shader declares `u_cloudShadowPass` (sdk postprocess/cloudShadowParams.ts) and has `u_castCloudShadows`
     *          on, and, where it has a strength (Sky Atmosphere's `u_cloudShadow`), above nothing. Null when no enabled pass does.
     */
    struct CloudShadowSettings {
        f32 extentKm = 0.0f;
        f32 unitsPerKm = 0.0f;
        bool cameraRelative = false;
        f32 altitudeKm = 0.0f;
        glm::dvec3 planetCentre{0.0};
        /// Base and top in kilometres for each of the two stock cloud layers.
        glm::vec4 layerHeights{0.0f};
    };
    const PostProcessPass* cloudShadowCaster(CloudShadowSettings& settings) const;
    /**
     * @brief Draw a sky's cloud shadow into the atlas tile `rect`, mapped to the world by `inverse`, before the
     * scene.
     */
    void drawCloudShadow(const glm::mat4& inverse, const glm::vec4& rect, const rg::PassContext& ctx);
    /// What the caster's cloud shadow is drawn from: the clouds' drift (both layers), evolution and weather, which move a little every frame,
    /// apart, and everything else it is set to as one hash, so a map drawn earlier can be told to still be what it would draw.
    struct CloudShadowInputs {
        u64 params = 0;
        glm::vec2 drift{0.0f};
        glm::vec2 drift2{0.0f};
        f32 evolve = 0.0f;
        /// Overcast and the two layers' coverage: what weather eases between values, a little every frame.
        glm::vec3 weather{0.0f};
    };
    /// False when no pass casts this frame.
    bool cloudShadowInputs(CloudShadowInputs& out) const;
    bool drawProjectedMaterial(u32 material, u32 instances, u32 scratch, const glm::vec4& sun,
                               const glm::vec4& receiverWindow, TextureHandle receiverDepth, TextureHandle movingDepth);
    /// Draws material @p material through PostProcess shader @p shader over the pass's viewport (RenderFrame::queueMaterialBake), its
    /// block in MaterialStore scratch @p scratch. False when it could not.
    bool drawMaterialThrough(u32 material, u32 shader, const std::vector<std::pair<std::string, glm::vec4>>& overrides, u32 scratch);
    bool canDrawMaterialOver(u32 material);
    bool drawMaterialOver(u32 material);

private:
    PostProcessPass* findPass(const std::string& name);
    /// The capture's node: the copy of @p pass drawn into the capture target. Declared in the chain so it runs with the
    /// frame's light and time bound, as the pass itself does.
    void cancelSkyCapture();
    void declareSkyCapture(const PostProcessPass& pass, rg::ResourceId input, rg::ResourceId effectInput);
    /** Intermediate/capture attachment format for the active pipeline mode. */
    GfxPixelFormat interFormat() const;
    /// Whether this frame's scene can be drawn in R11G11B10F, half the bytes of a half float colour: the level asks for it, the device can,
    /// and nothing reads the scene's alpha (a sky laid under it does; so does a copy of its samples, which is made in the chain's format).
    bool packsSceneColor();
    bool openSceneTarget(const f32* clearColor);
    void commitFormat();
    /** The shape of every target in a chain, the scene target included. */
    rg::TargetDesc chainTarget(bool withDepth) const;
    rg::TargetDesc blitSourceTarget(bool withDepth) const;
    void ensureGraph();
    void ensureScreenQuad();
    void drawScreenQuad();
    /// @p over: composite onto the target by the source's coverage (premultiplied) instead of replacing it.
    void applyPassPipeline(const Shader& shader, bool over = false, bool additive = false);
    void renderPass(PostProcessPass& pass, const rg::PassContext& ctx, bool skyGeometryOnly = false);
    /// A compute pass: its params and the size into a block each, the picture, the depth and the output bound, one dispatch over it.
    void computePass(PostProcessPass& pass, const rg::PassContext& ctx);
    /// Whether a pass has anything to run on this device: a drawn pass always, a compute one only where there is compute.
    bool runnable(const PostProcessPass& pass) const;
    const PostProcessPass* sceneHeightFogPass() const;
    /// Whether a drawn pass is waiting on its program: compiles run in the background (the device skips pending programs) and the
    /// browser has not finished this one. Such a pass draws nothing that frame - its whole effect, and anything that borrows its shader.
    bool programPending(const PostProcessPass& pass) const;
    /// Compute programs by source, kept while the pipeline lives: the passes are pushed again every camera, and a
    /// program is a compiled pipeline, not something to build per frame.
    std::unordered_map<std::string, ComputeHandle> compute_cache_;
    /// The voxel GI's cache lives here, across frames: what it has seen is the point of it. One per camera, since a cache is a
    /// window around the eye and two eyes would take turns tearing each other's down.
    std::unordered_map<u64, Unique<VoxelGI>> voxel_gis_;
    std::unordered_map<u64, Unique<DynamicGI>> dynamic_gis_;
    /// The size block a compute pass reads, one for all of them (each dispatch writes it just before it runs).
    BufferHandle compute_view_ubo_ = BufferHandle::Invalid;
    /// Declares one chain onto an already-begun graph and runs it, ending in the
    /// output target. @p scene is the resource the first effect reads.
    void runChain(std::vector<PostProcessPass>& passes, rg::ResourceId scene, bool sceneAlphaIsCoverage = false);
    /// The chain's last pass: the output transform, then the copy into the
    /// output target's viewport.
    /// @p encoded: the picture is what the display shows already (setPassDisplay).
    void blitPass(bool sky, bool encoded);
    /// Whether the present would do to the picture nothing a table of colours cannot, and @p pass has one that is ready.
    bool drawsForDisplay(const PostProcessPass& pass) const;
    void recycleParamUbos(PostProcessPass& pass);
    resource::ShaderHandle exactCopyShader();
    /// The blit variant the current output transform, present and display LUT need, compiled on demand.
    resource::ShaderHandle outputShader(bool sky);
    /// The variant of the blit with these features, or an invalid handle when it does not compile.
    resource::ShaderHandle blitVariant(bool upscale, bool pixelArt, OutputTransform transform, bool lut,
                                       bool intermediate = false, bool sky = false);
    bool compositesToScreen() const { return screenCaptureActive_ && output_target_fbo_ == FramebufferHandle::Default; }
    /// Binds what every variant of the blit declares: its parameter block (the display LUT's amount) and the table's texture.
    /// @p layerExposure: the stops the full-resolution composite scales its layers by (u_layerExposure); every other variant reads 0.
    void bindBlitInputs(const resource::ShaderHandle& shader, f32 layerExposure = 0.0f);
    /// One variant of blit.esshader, by feature.
    resource::ShaderHandle compileBlit(const std::vector<std::string>& features);
    /// Frees a pass's GPU-side param UBO (clearPasses/shutdown).
    void releasePassResources(PostProcessPass& pass);
    /** @brief A params UBO of `bytes`, reusing one a cleared chain left, so per-frame chains do not allocate. */
    BufferHandle takeParamUbo(u32 bytes, const void* data);
    void dropSpareParamUbos();
    struct SpareParamUbo { BufferHandle handle; u32 bytes; u32 clears; };
    std::vector<SpareParamUbo> spare_param_ubos_;

    GfxDevice& device_;
    RenderContext& context_;
    resource::ResourceManager& resourceManager_;

    /// The frame's graph when one was given; `ownedGraph_` otherwise.
    rg::RenderGraph* graph_ = nullptr;
    /// The frame's graph, kept so a shutdown can hand it back. Null with no frame.
    rg::RenderGraph* frameGraph_ = nullptr;
    Unique<rg::RenderGraph> ownedGraph_;
    VertexLayoutHandle screen_quad_layout_ = VertexLayoutHandle::Invalid;
    BufferHandle projected_triangle_indices_ = BufferHandle::Invalid;
    BufferHandle screen_quad_vbo_ = BufferHandle::Invalid;
    resource::ShaderHandle blitShader_;
    /// The other variants of the same file the last pass needs (a curve, the resampling upscaler, the display LUT), by feature set, compiled when
    /// a chain first asks. An invalid handle is a variant that would not compile: asked for once, not again.
    std::unordered_map<u32, resource::ShaderHandle> blitVariants_;
    u32 display_lut_texture_ = 0;
    f32 display_lut_amount_ = 0.0f;
    /// The last pass's parameter block (the display LUT's amount): one for every variant of the blit, written when the amount changes.
    BufferHandle blitParamUbo_ = BufferHandle::Invalid;
    f32 blitParamAmount_ = -1.0f;
    f32 blitParamLayerExposure_ = 0.0f;
    resource::ShaderHandle copyShader_;
    /// The copy that keeps alpha (grabScene(false)): the opaque scene kept aside and put back around the blended draws.
    resource::ShaderHandle exactCopyShader_;
    resource::ShaderHandle copyDepthShader_[2];
    resource::ShaderHandle occlusionDepthShader_;
    bool occlusionDepthTried_ = false;
    /// The selection outline, and the scene depth its mask is laid on.
    resource::ShaderHandle outlineShader_;
    resource::ShaderHandle fullResolutionDepthShader_;
    /// The composite over a picture that is still scene values (0), and over a display picture, one per output curve (1 + curve).
    std::unordered_map<u32, resource::ShaderHandle> fullResolutionOverShaders_;
    std::function<void()> fullResolutionPrepare_;
    std::function<void()> fullResolutionDraw_;
    std::vector<rg::ResourceId> fullResolutionDependencies_;
    void declareFullResolutionPasses(rg::ResourceId out, rg::ResourceId exposureMap, f32 exposure);
    void drawFullResolutionDepth();
    void drawFullResolutionOver(TextureHandle picture, TextureHandle exposureMap, f32 exposure);
    resource::ShaderHandle outlineGroundShader_;
    rg::ResourceId selectionMask_ = rg::kNoResource;

    std::vector<PostProcessPass> passes_;
    u32 width_ = 0;
    u32 height_ = 0;
    /// The size the pool's targets are for, and how many frames in a row began at another.
    u32 pool_width_ = 0;
    u32 pool_height_ = 0;
    u32 frames_resized_ = 0;
    bool initialized_ = false;
    bool inFrame_ = false;
    bool scene_distance_fog_applied_ = false;
    bool bypass_ = false;
    bool linear_output_ = false;
    /// The format this frame committed to; see commitFormat().
    HdrFormatDecision frame_format_{};
    bool scene_packed_ = false;
    /// What screenFBO_ was created with, so a policy change can be noticed.
    GfxPixelFormat screenFBOFormat_ = GfxPixelFormat::RGBA8;
    bool scene_needs_depth_ = false;
    bool scene_has_depth_ = false;
    /// What the PROJECT asked for (policy). 4 matches what a browser gives its
    /// own drawing buffer, which is the quality a chain-less frame always had.
    u32 requested_samples_ = 4;
    /// What the scene target actually rasterises with: the request clamped by
    /// the device's ceiling. Never read the ceiling as if it were the answer.
    u32 scene_samples_ = 1;
    void applySampleRequest();
    OutputTransform output_transform_ = OutputTransform::None;
    f32 view_exposure_ = 0.0f;
    /// The graph resource the scene is drawn into, live between begin() and end().
    rg::ResourceId sceneResource_ = rg::kNoResource;
    /// The first pass of the occlusion effect declared ahead of the scene's colour this frame (declareLightingAO), -1 for none.
    i32 lighting_ao_first_ = -1;
    /// The first pass of a live SSAO or GTAO effect whose four passes all run, -1 for none.
    i32 lightingAOEffect() const;
    TextureHandle sceneTexture_ = TextureHandle::Invalid;

    FramebufferHandle output_target_fbo_ = FramebufferHandle::Default;
    u32 output_vp_x_ = 0;
    u32 output_vp_y_ = 0;
    bool present_required_ = false;
    bool present_pixel_art_ = false;
    bool present_over_ = false;
    bool background_sky_ = false;
    bool compute_needs_depth_ = false;
    bool selection_wanted_ = false;
    u32 output_vp_w_ = 0;
    u32 output_vp_h_ = 0;

    /// What a temporal pass remembers of one view between frames.
    struct TemporalState {
        glm::mat4 current{1.0f};
        glm::mat4 previous{1.0f};
        /// The render origin `current` was made for: the next frame's `previous` is it, taken to the origin then.
        glm::dvec3 origin{0.0};
        /// The sub-pixel shift (NDC) the scene was drawn with this frame; a temporal pass reads the frame back without it.
        glm::vec2 jitter{0.0f};
        /// Sun direction and whether it came from a scene light when this feedback was drawn.
        glm::vec4 sun{0.0f};
        u32 frame = 0;
        /// The frame whose chain last wrote the history; a gap means the history
        /// is of a picture this one no longer follows.
        u32 writtenFrame = 0;
        u64 writtenRenderFrame = 0;
        Unique<Framebuffer> history[2];
        u32 readIndex = 0;
        bool valid = false;
        u32 width = 0;
        u32 height = 0;
        GfxPixelFormat format = GfxPixelFormat::RGBA8;
    };
    std::unordered_map<u64, TemporalState> temporal_;
    u64 temporalKey_ = 0;
    /// Every key anything is remembered under (temporal_, feedback_ and the two GIs): whose it is, and when it was last selected.
    struct KeptView {
        u32 camera = 0;
        u64 seen = 0;
    };
    std::unordered_map<u64, KeptView> kept_views_;
    u32 camera_ = 0;
    u64 drawn_frames_ = 0;
    void keepView(u64 key) { kept_views_[key] = {camera_, drawn_frames_}; }
    u64 renderFrame_ = 0;
    bool historyFromPreviousRenderFrame(const TemporalState& state) const {
        return renderFrame_ == 0 || state.writtenRenderFrame == renderFrame_ - 1;
    }
    bool passIsTemporal(const PostProcessPass& pass);
    /// A temporal pass that also makes the picture bigger: its shader declares `u_upscale`. It resolves the frame drawn at the chain's size
    /// into a history the size of the output, and every pass after it runs at that size.
    bool passIsUpscaler(const PostProcessPass& pass);
    /// How many shifts a pixel is walked through before the pattern repeats: more when the picture is drawn smaller than it is shown, since
    /// each output pixel then needs more distinct samples to be covered.
    u32 jitterPhases() const;
    bool passUsesLights(const PostProcessPass& pass);
    /// Some enabled pass of the chain reads the surface record.
    bool passesWantGBuffer();
    bool scene_gbuffer_ = false;
    u32 environment_texture_ = 0;
    u32 shadow_texture_ = 0;
    rg::ResourceId shadow_resource_ = rg::kNoResource;
    /// The motion pass's target, kept across frames for its size, and whether this frame drew into it.
    Unique<Framebuffer> cover_fbo_;
    u32 cover_serial_ = 0;
    rg::ResourceId cover_resource_ = rg::kNoResource;
    /// A sky's panorama, drawn on request from a copy of its pass and read back (requestSkyCapture).
    struct SkyCapture {
        enum class State : u8 { Idle, Requested, Drawn, Reading };
        State state = State::Idle;
        std::string pass;
        u32 width = 64;
        u32 height = 32;
        Unique<Framebuffer> target;
        PostProcessPass copy;
        ReadbackHandle readback = ReadbackHandle::Invalid;
        std::vector<u8> pixels;
    };
    SkyCapture sky_capture_;
    /// The caster's pass as drawCloudShadow draws it: the same shader and settings, with the map's own params and parameter buffer.
    PostProcessPass cloud_shadow_copy_;
    /// While drawCloudShadow draws into the atlas: renderPass binds a white texture where it would bind the atlas.
    bool drawing_cloud_shadow_ = false;
    resource::ShaderHandle rgbmShader_;
    bool cover_active_ = false;
    glm::mat4 cover_matrix_{1.0f};
    /// The matrix of the map the target holds and the target it was declared on (see lastCover): kept across chainDone.
    glm::mat4 cover_last_matrix_{1.0f};
    u32 cover_last_serial_ = 0;
    /// What the map in the target was drawn on; cleared when the target is made again.
    Stamp cover_drawn_;
    Unique<Framebuffer> velocity_fbo_;
    rg::ResourceId velocity_resource_ = rg::kNoResource;
    bool velocity_active_ = false;
    bool passHasTexture(const PostProcessPass& pass, const char* name);
    /// A pass that has the overhead cover map drawn for it (it states a reach, u_shelterRange), not one that only reads it.
    bool passDrawsCover(const PostProcessPass& pass);
    /// A history made (or kept) at @p w x @p h, or null when it cannot be.
    TemporalState* prepareHistory(TemporalState& state, u32 w, u32 h, GfxPixelFormat format);
    /// The pass writes a measurement, so its target is a float one where the device has them.
    bool passIsHighPrecision(const PostProcessPass& pass);
    /// Whether the pass writes light alone, which needs no alpha (#pragma lightonly).
    bool passWritesLight(const PostProcessPass& pass);
    /// Per pass, per view: what a `u_feedback` pass remembers.
    std::unordered_map<u64, TemporalState> feedback_;
    u64 feedbackKey(const std::string& passName) const;

    Unique<Framebuffer> screenFBO_;
    bool screenFBOCreated_ = false;
    bool screenCaptureActive_ = false;
    std::vector<PostProcessPass> screenPasses_;

    PostProcessPass* findScreenPass(const std::string& name);
    void ensureScreenFBO(u32 width, u32 height);
};

}  // namespace esengine
