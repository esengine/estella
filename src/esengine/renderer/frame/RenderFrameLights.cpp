// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderFrameLights.cpp
 * @brief   Collects probes, reflections, lights and the environment from the registry.
 */
#include "./RenderFrame.hpp"
#include "../LightPulse.hpp"
#include "../rhi/Shader.hpp"
#include "../store/LightStore.hpp"
#include "../draw/MeshGeometry.hpp"
#include "../../ecs/components/Transform.hpp"
#include "../../ecs/components/Light.hpp"
#include "../../ecs/components/ReflectionProbe.hpp"
#include "../../core/FrameProfiler.hpp"
#include "../../core/Log.hpp"
#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>
#include "../../math/Math.hpp"

#include <array>

namespace esengine {

/// Where a light aims: the entity's forward, its rotation applied to -Z. A light
/// without a Transform aims the way an unrotated one does, which is into the screen —
/// where a 2D scene's light comes from.
static glm::vec3 lightForward(ecs::Transform* transform) {
    if (!transform) return glm::vec3(0.0f, 0.0f, -1.0f);
    transform->ensureDecomposed();
    return transform->worldRotation * glm::vec3(0.0f, 0.0f, -1.0f);
}

// The clock writes rotations through the parent chain in the SDK. Compose the
// same rotations here so nonuniform scale cannot shear an astronomical direction.
static glm::vec3 clockLightForward(ecs::Registry& registry, Entity entity) {
    glm::quat rotation{1.0f, 0.0f, 0.0f, 0.0f};
    for (Entity ancestor = entity; registry.valid(ancestor); ancestor = registry.childOf().target(ancestor)) {
        if (const auto* transform = registry.tryGet<ecs::Transform>(ancestor)) {
            rotation = glm::normalize(transform->rotation) * rotation;
        }
    }
    return rotation * glm::vec3(0.0f, 0.0f, -1.0f);
}

/**
 * @brief Gathers the frame's probe volumes: a world box each, and the grid inside it.
 *
 * @details A volume BORROWS its coefficients from the resource manager rather than
 *          copying them — the store is filled and read within one collect, and a
 *          grid is kilobytes an every-frame copy would spend nothing to gain.
 */
void RenderFrame::collectProbes(ecs::Registry& registry) {
    ProbeStore& probes = context_.probes();
    probes.clear();

    auto view = registry.activeView<ecs::LightProbeVolume>();
    for (auto entity : view) {
        const auto& volume = view.get(entity);
        if (!volume.enabled) continue;
        // A volume filled at run time (a capture's grid) reads that instead of what it was baked with.
        const auto overridden = probe_overrides_.find(static_cast<u32>(entity));
        const ProbeVolume* grid = resource_manager_.getProbeVolume(
            overridden != probe_overrides_.end() ? overridden->second : volume.probes);
        if (!grid) continue;
        // The box is axis-aligned around the entity's world position: a grid was
        // solved on world axes, so a turned volume would be read along axes it
        // never had. Scale is not read for the same reason.
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (transform) transform->ensureDecomposed();
        const glm::vec3 centre = transform ? rebased(*transform) : rebased(glm::vec3(0.0f));
        const glm::vec3 half = glm::abs(volume.halfExtents);
        probes.add(centre - half, centre + half, grid);
    }

    // Per object only (a quality level for a weak GPU): no atlas is laid out or held, and every draw reads its one value.
    if (!probes_per_pixel_) {
        if (probe_atlas_) probe_atlas_.reset();
        probes.forgetAtlas();
        return;
    }
    // 256 is the 3D side WebGL2 guarantees; a grid past it keeps the per-object read rather than failing.
    if (probes.layoutAtlas(256) && probes.atlasWidth() > 0) {
        probes.fillAtlas(probe_atlas_texels_);
        probe_atlas_ = Texture::createVolume(device_, GfxContent::retained(), probes.atlasWidth(), probes.atlasHeight(),
                                             probes.atlasDepth(), probe_atlas_texels_.data(), TextureFormat::RGBA16F);
    }
    probes.setAtlasTexture(probes.atlasWidth() > 0 && probe_atlas_ ? probe_atlas_->getId() : 0);
}

/**
 * @brief Gathers reflection probes: a box and its baked atlas column each.
 *
 * @details Runs after the lights and overrides them, since a bake's column 0 is the sky it was solved under.
 */
void RenderFrame::collectReflections(ecs::Registry& registry) {
    ReflectionStore& store = context_.reflections();
    store.clear();

    auto view = registry.activeView<ecs::ReflectionProbe>();
    for (auto entity : view) {
        const auto& probe = view.get(entity);
        if (!probe.enabled || !probe.reflection.isValid()) continue;
        auto* transform = registry.tryGet<ecs::Transform>(entity);
        if (!transform) continue;
        transform->ensureDecomposed();
        const glm::vec3 centre = rebased(*transform);
        const glm::vec3 half = glm::abs(probe.halfExtents);
        store.add(centre - half, centre + half, probe.slot, probe.reflection.id());
    }
    // Probe volumes filled at run time reflect their capture too, a column each of the atlas the SDK built from them;
    // the frame binds one atlas, so a scene with baked reflection probes keeps those.
    if (store.empty() && !probe_reflections_.empty()) {
        auto volumes = registry.activeView<ecs::LightProbeVolume>();
        for (auto entity : volumes) {
            const auto found = probe_reflections_.find(static_cast<u32>(entity));
            if (found == probe_reflections_.end() || !volumes.get(entity).enabled) continue;
            auto* transform = registry.tryGet<ecs::Transform>(entity);
            if (!transform) continue;
            transform->ensureDecomposed();
            const glm::vec3 centre = rebased(*transform);
            const glm::vec3 half = glm::abs(volumes.get(entity).halfExtents);
            store.add(centre - half, centre + half, found->second.slot, found->second.environment);
        }
    }
    if (store.empty()) return;

    const Environment* baked =
        resource_manager_.getEnvironment(resource::EnvironmentHandle(store.environment()));
    if (!baked || !baked->hasSpecular()) return;
    Texture* atlas = resource_manager_.getTexture(baked->specular);
    if (!atlas) return;

    // Boxes by COLUMN and not in the order the registry walked them: the shader
    // indexes by the number written on the probe, and a frame that packed them
    // tightly would project one room's reflection onto another's walls.
    glm::vec4 boxes[2 * MAX_REFLECTION_PROBES]{};
    u32 highest = 0;
    for (const ReflectionStore::Probe& probe : store.probes()) {
        const u32 at = (probe.slot - 1) * 2;
        boxes[at] = glm::vec4(probe.min, 0.0f);
        boxes[at + 1] = glm::vec4(probe.max, 0.0f);
        highest = std::max(highest, probe.slot);
    }
    environment_texture_id_ = atlas->getId();
    context_.lights().setReflections(
        glm::vec4(1.0f, baked->maxRange, static_cast<f32>(baked->mipCount) - 1.0f,
                  baked->faceSize),
        boxes, highest);
}

/// A direction in an environment's own frame, in the world's: the inverse of the
/// shaders' envDirection, which turns a world direction by -yaw about +Y.
static glm::vec3 environmentToWorld(const glm::vec3& d, f32 yawDegrees) {
    const f32 a = glm::radians(yawDegrees);
    const f32 c = std::cos(a), s = std::sin(a);
    return {c * d.x + s * d.z, d.y, -s * d.x + c * d.z};
}

void RenderFrame::collectLights(ecs::Registry& registry) {
    LightStore& lights = context_.lights();
    lights.clear();
    shadow_casters_.clear();
    mesh_shadows_requested_ = false;
    positional_lights_ = false;
    cloud_sun_slot_ = -1;
    light_cap_.clear();
    baked_lamps_.clear();
    environment_texture_id_ = 0;
    environment_awaited_ = false;
    sky_texture_id_ = 0;
    draw_sky_ = false;
    scene_sky_available_ = false;

    if (view_lighting_.studio) {
        collectStudioLights(registry);
        return;
    }

    // The frame's environment is decided before any light is: a directional light
    // following its sun needs it, and whether one does decides which irradiance
    // the environment lights with — so the answer cannot depend on registry order.
    auto view = registry.activeView<ecs::Light>();
    Entity skyLight{};
    const Environment* sky = nullptr;
    glm::vec3 skyScale(0.0f);
    f32 skyYaw = 0.0f;
    bool sunFollowed = false;
    for (auto entity : view) {
        const auto& light = view.get(entity);
        // A light fading in should not stall the frame to compile its receiver.
        mesh_shadows_requested_ |= light.meshShadows;
        const auto lightType = static_cast<ecs::LightType>(light.type);
        positional_lights_ |= lightType == ecs::LightType::Point || lightType == ecs::LightType::Spot;
        if (!light.enabled || light.intensity <= 0.0f || !std::isfinite(light.intensity)) continue;
        const auto type = static_cast<ecs::LightType>(light.type);
        if (type == ecs::LightType::Directional && light.followEnvironmentSun) sunFollowed = true;
        if (sky || type != ecs::LightType::Ambient || !environmentOf(light).isValid()) continue;
        if (const Environment* environment = resource_manager_.getEnvironment(environmentOf(light))) {
            sky = environment;
            skyLight = entity;
            const glm::vec3 rgb = linear_color_ ? math::srgbToLinear(glm::vec3{light.color})
                                                : glm::vec3{light.color};
            skyScale = rgb * light.intensity;
            skyYaw = light.environmentRotation;
        }
    }
    // How the baked reflections are shown: the frame's environment light says, else the first ambient light does.
    {
        const ecs::Light* tone = nullptr;
        for (auto entity : view) {
            const auto& light = view.get(entity);
            if (!light.enabled || static_cast<ecs::LightType>(light.type) != ecs::LightType::Ambient) continue;
            if (entity == skyLight) { tone = &light; break; }
            if (!tone) tone = &light;
        }
        if (tone) context_.lights().setReflectionTone(tone->reflectionScale, tone->reflectionSaturation);
        context_.lights().setBakedTint(tone ? glm::vec3(tone->bakedTint) : glm::vec3(1.0f));
    }
    const bool sunCast = sunFollowed && sky && sky->hasSun;
    if (sunCast) {
        light_cap_.environmentSun = true;
        light_cap_.environmentSunAim = -environmentToWorld(sky->sunDirection, skyYaw);
    }

    // Gather non-ambient lights, then (if over the UBO's cap) keep the most intense — the
    // brightest contribute most, and an explicit importance cull beats silently dropping
    // whichever happened to come last in iteration order. Ambient lights sum without a cap.
    std::vector<CollectedLight>& collected = light_scratch_;
    collected.clear();
    // A light's Transform need is type-dependent. Ambient is a flat scene-wide term and
    // reads none of it; Directional takes only the rotation, so it works without one and
    // aims into the screen; Point/Spot need a position and are skipped without one.
    for (auto entity : view) {
        const auto& light = view.get(entity);
        if (!light.enabled || light.intensity <= 0.0f || !std::isfinite(light.intensity)) continue;

        const auto type = static_cast<ecs::LightType>(light.type);
        // color.a is unused; intensity carries the strength. Authored sRGB ->
        // linear when the frame lights in linear space.
        const glm::vec3 rgb = linear_color_ ? math::srgbToLinear(glm::vec3{light.color})
                                            : glm::vec3{light.color};
        if (type == ecs::LightType::Ambient) {
            // An environment REPLACES this light's flat term rather than adding to
            // it: its coefficients already carry the same colour, and summing both
            // would light the scene twice from one source.
            if (collectEnvironment(light, rgb * light.intensity,
                                   sunCast && entity == skyLight)) continue;
            lights.addAmbient(rgb * light.intensity);
            if (light.hemisphere) {
                const glm::vec3 ground = linear_color_ ? math::srgbToLinear(glm::vec3{light.groundColor})
                                                       : glm::vec3{light.groundColor};
                lights.addAmbientGround((ground - rgb) * light.intensity);
            }
            continue;
        }

        const bool followsSun = type == ecs::LightType::Directional && light.followEnvironmentSun;
        if (followsSun && !sunCast) {
            light_cap_.refused.push_back({entity, static_cast<u8>(type), light.intensity,
                                          LightRefusal::NoEnvironmentSun});
            continue;
        }

        GpuLight gpu;
        bool castsMeshShadow = false;
        ShadowCaster caster;
        caster.light = entity;
        caster.split = std::isfinite(light.cascadeSplit) ? std::clamp(light.cascadeSplit, 0.0f, 1.0f) : 0.75f;
        caster.bias = std::isfinite(light.shadowBias) ? std::clamp(light.shadowBias, 0.0f, 16.0f) : 1.5f;
        caster.slopeFloor = std::isfinite(light.shadowSlopeFloor) ? std::clamp(light.shadowSlopeFloor, 0.01f, 1.0f) : 0.15f;
        // The sun is the environment's, so the ambient light's colour and intensity
        // scale it as they scale the rest of the panorama; this light's own scale on top.
        // A pulse dims from the authored intensity as the frame clock runs; the component keeps what was set.
        const f32 intensity = light.intensity * lightPulseFactor(light, elapsed_, static_cast<u32>(entity));
        gpu.color = glm::vec4(followsSun ? sky->sunColor * skyScale * rgb : rgb, intensity);
        // shadow.x = penumbra softness (all types); shadow.y = directional march distance (only the
        // directional branch of shadowFactor2D reads it; 0 keeps directional shadows off).
        gpu.shadow = glm::vec4(std::max(light.shadowSoftness, 0.0f),
                               std::max(light.shadowDistance, 0.0f), 0.0f, 0.0f);
        // Clamped when packed, since a negative exponent would light beyond the radius. y is the ramp's power, or for
        // inverse-square lights minus the world units per metre.
        gpu.falloff = glm::vec4(std::max(light.innerRadius, 0.0f),
                                light.inverseSquare ? -world_units_per_meter_ : std::max(light.falloff, 0.0f),
                                // w: the shape mask channel, -1 for a light with no shape of its own. A zero would read channel 0 of whatever sits on that unit.
                                std::clamp(light.shadowStrength, 0.0f, 1.0f), -1.0f);
        // The sprite layers it reaches ride above the tile count the shadow atlas fills in later.
        gpu.shadowMap.y = LIGHT_TILE_BITS * packLightLayerRange(light.layerMin, light.layerMax);
        if (type == ecs::LightType::Directional) {
            // z=1 flags directional (no attenuation) in the shader; w carries the aim's third
            // component, which only a directional light has a use for — point and spot spend
            // that slot on their falloff radius.
            const glm::vec3 aim = light.aimFollowedSun ? clockLightForward(registry, entity)
                : followsSun ? light_cap_.environmentSunAim : lightForward(registry.tryGet<ecs::Transform>(entity));
            gpu.posDir = glm::vec4(aim.x, aim.y, 1.0f, aim.z);
            // Under the horizon of a sky that lights the scene a sun is behind the ground, as that sky draws it: it lit two-sided
            // grass and leaves from beneath a night sky, through the land.
            if (sky_horizon_.w > 0.0f) {
                const f32 height = glm::dot(-aim, glm::vec3(sky_horizon_));
                const f32 risen = glm::smoothstep(sky_horizon_range_.x, sky_horizon_range_.y, height);
                gpu.color.a *= glm::mix(1.0f, risen, sky_horizon_.w);
            }
            // A source infinitely far away has no half-extent a map can divide by a
            // distance, so what it carries is the angle it subtends — as its tangent,
            // which is what the penumbra is made of either way.
            gpu.shadowMap.z = std::tan(glm::radians(
                std::clamp(light.sourceAngle, 0.0f, 179.0f) * 0.5f));
            if (light.meshShadows && gpu.color.a > 0.0f) {
                castsMeshShadow = true;
                caster.shape = ShadowShape::Box;
                caster.dir = aim;
                caster.extent = std::max(light.shadowExtent, 0.0f);
            }
        } else {  // Point / Spot — world position from the Transform, w=falloff radius.
            auto* transform = registry.tryGet<ecs::Transform>(entity);
            if (!transform) continue;  // a positional light with no position casts nothing
            transform->ensureDecomposed();
            const glm::vec3 p = rebased(*transform);
            const f32 typeId = (type == ecs::LightType::Spot) ? 2.0f : 0.0f;
            gpu.posDir = glm::vec4(p.x, p.y, typeId, light.radius);
            // The height a surface with real geometry measures against. A sprite has no
            // depth of its own and keeps the plane's convention, so this reaches only the
            // MESH_NORMALS half of the lighting loop.
            gpu.shadow.z = p.z;
            if (type == ecs::LightType::Spot) {
                // Split across two slots because the two shading halves read different
                // parts: the plane's xy, and the whole of it in three.
                const glm::vec3 aim = lightForward(transform);
                // Keep the true 3D aim; the 2D substitute belongs where the plane convention applies. Keep the authored outer
                // cutoff and a representable ramp for hard cones.
                const f32 outerAngle = std::clamp(light.outerAngle, 0.0f, 180.0f);
                const f32 innerAngle = std::clamp(light.innerAngle, 0.0f, outerAngle);
                const f32 outerCos = std::cos(glm::radians(outerAngle * 0.5f));
                const f32 innerCos = std::max(std::cos(glm::radians(innerAngle * 0.5f)),
                                              outerCos + std::numeric_limits<f32>::epsilon());
                gpu.spot = glm::vec4(aim.x, aim.y, innerCos, outerCos);
                gpu.shadow.w = aim.z;
                caster.dir = aim;
                caster.outerAngle = outerAngle;
            }
            // A cone's map is the cone it opens. A point opens none and lights every
            // direction, so its map is six cones at right angles — the same projection,
            // six times.
            if (light.meshShadows) {
                castsMeshShadow = true;
                caster.shape = type == ecs::LightType::Spot ? ShadowShape::Cone
                                                              : ShadowShape::Cube;
                caster.pos = p;
                caster.range = std::max(light.radius, 0.0f);
            }
        }
        collected.push_back({gpu, castsMeshShadow, caster, light.bakedDirect});
        // Whatever the light limit leaves out below: a surface that follows a baked light takes no slot for it.
        if (light.bakedDirect && light.mobility == static_cast<i32>(ecs::LightMobility::Stationary)) {
            baked_lamps_.emplace_back(entity, glm::vec3(gpu.color) * std::max(gpu.color.a, 0.0f));
        }
    }

    const QualityValues& quality = context_.qualityValues();
    const u32 loopLimit = std::clamp(quality.count(QualityValue::LoopLights), 1u, MAX_LIGHTS);
    // A device with kernels sorts the lights past the loop's into a grid of the view, and its programs read nothing else.
    lights.useGrid(device_.supportsCompute());
    const u32 tiledLimit = lights.usesGrid() && !light_grid_->available()
        ? 0u : std::min(quality.count(QualityValue::TiledLights), lights.tiledCapacity());
    light_cap_.limit = loopLimit + tiledLimit;
    light_cap_.requested = static_cast<u32>(collected.size() + light_cap_.refused.size());
    const u32 loopCount = static_cast<u32>(std::min<usize>(collected.size(), loopLimit));
    const bool overflow = collected.size() > loopLimit;
    auto& order = light_order_scratch_;
    if (overflow) {
        order.clear();
        order.reserve(collected.size());
        for (u32 i = 0; i < collected.size(); ++i) {
            const auto& item = collected[i];
            const bool directional = item.gpu.posDir.z > 0.5f && item.gpu.posDir.z < 1.5f;
            const u32 priority = directional ? 0u : item.castsMeshShadow ? 1u : 2u;
            order.push_back({item.gpu.color.a, 0.0f, priority, i});
        }
        const auto brighter = [](const LightOrder& a, const LightOrder& b) {
            if (a.priority != b.priority) return a.priority < b.priority;
            if (a.brightness != b.brightness) return a.brightness > b.brightness;
            return a.index < b.index;
        };
        std::sort(order.begin(), order.end(), brighter);
        // More lamps than the frame carries: the ones this view would miss the most stay, and stay in order of brightness, so which
        // of them have a loop slot is what it would be without the others.
        const auto lamps = std::find_if(order.begin(), order.end(), [](const LightOrder& o) { return o.priority == 2u; });
        const usize held = std::min<usize>(static_cast<usize>(lamps - order.begin()), loopLimit);
        const usize room = loopLimit + tiledLimit - held;
        if (static_cast<usize>(order.end() - lamps) > room) {
            for (auto it = lamps; it != order.end(); ++it) {
                it->importance = lightImportance(view_projection_, lightSphere(collected[it->index].gpu), it->brightness);
            }
            std::sort(lamps, order.end(), [&](const LightOrder& a, const LightOrder& b) {
                return a.importance != b.importance ? a.importance > b.importance : brighter(a, b);
            });
            std::sort(lamps, lamps + static_cast<std::ptrdiff_t>(room), brighter);
        }
        for (usize i = loopCount; i < order.size(); ++i) {
            const auto& rest = collected[order[i].index];
            if (order[i].priority == 2u && lights.tiledCount() < tiledLimit) {
                lights.addTiledLight(rest.gpu, rest.baked);
                continue;
            }
            light_cap_.refused.push_back({rest.caster.light, static_cast<u8>(rest.gpu.posDir.z),
                                          rest.gpu.color.a, LightRefusal::Capacity});
        }
        // Said once for each number there has not been yet: which lights they are changes as the view moves, and the report has them.
        const u32 dropped = static_cast<u32>(collected.size()) - loopCount - lights.tiledCount();
        if (dropped > lights_dropped_said_ && loopLimit == MAX_LIGHTS && tiledLimit == lights.tiledCapacity()) {
            lights_dropped_said_ = dropped;
            ES_LOG_WARN("collectLights: {} of {} lights are not in this frame; the {} this view would miss the most are", dropped,
                        collected.size(), loopCount + lights.tiledCount());
        }
    }
    light_cap_.accepted = loopCount + lights.tiledCount();
    bool haveShadowSun = false;
    std::array<Entity, MAX_LIGHTS> loopEntities;
    for (u32 slot = 0; slot < loopCount; ++slot) {
        const auto& item = collected[overflow ? order[slot].index : slot];
        loopEntities[slot] = item.caster.light;
        const bool directionalShadow = item.caster.shape == ShadowShape::Box;
        // Only a retained, shining directional light can claim the sun's one set of cascades.
        if (item.castsMeshShadow && (!directionalShadow || !haveShadowSun)) {
            ShadowCaster caster = item.caster;
            caster.slot = slot;
            shadow_casters_.push_back(caster);
            haveShadowSun |= directionalShadow;
        }
        lights.addLight(item.gpu, item.baked);
    }
    const glm::vec4 sun = lights.primarySun();
    if (sun.w > 0.5f && glm::length(glm::vec3(sun)) > 1e-6f) {
        cloud_sun_slot_ = lights.primarySunSlot();
        cloud_sun_aim_ = -glm::vec3(sun);
    }
    // ...and what of the view each light can reach.
    lights.markLights(view_projection_);
    declareLightGrid(LightView::Main, view_projection_);

    // Both masks use the lights the loop accepted. A second shadow layer is
    // available when the shape pass did not claim it.
    collectShape2D(registry, {loopEntities.data(), loopCount});
    collectShadow2D(registry);
    prepareFrameScreen();
    collectRadiance2D(registry);
}

// The studio sky: radiance a + b*y (lighter above), so surfaces read by facing without lights. Its nine
// coefficients are a/Y00 and (2/3)*b/Y1.
static void neutralSkyIrradiance(std::array<glm::vec3, 9>& sh) {
    constexpr f32 a = 0.45f;
    constexpr f32 b = 0.15f;
    sh.fill(glm::vec3(0.0f));
    sh[0] = glm::vec3(a / 0.282095f);
    sh[1] = glm::vec3((2.0f / 3.0f) * b / 0.488603f);
}

void RenderFrame::declareLightGrid(LightView view, const glm::mat4& viewProjection) {
    if (context_.lights().gridLights().empty()) return;
    // The plane flat surfaces are lit in is the world's zero (flatPlaneZ in the frame header).
    const f32 planeZ = static_cast<f32>(-renderOrigin().z);
    declareCompute("light-grid", [this, view, viewProjection, planeZ] {
        ES_PROFILE_SCOPE("render.lights.dispatch");
        light_grid_->sort(view, context_.lights(), viewProjection, planeZ);
        if (view == LightView::Main) context_.lights().setGridBuffers(light_grid_->buffers(view));
        ES_PROFILE_COUNTER("render.lights.gridDispatches", light_grid_->takeDispatches());
    });
}

void RenderFrame::lightThrough(LightView view, const glm::mat4& viewProjection) {
    auto& lights = context_.lights();
    lights.setTiledView(viewProjection);
    if (light_grid_) lights.setGridBuffers(light_grid_->buffers(view));
}

void RenderFrame::collectStudioLights(ecs::Registry& registry) {
    LightStore& lights = context_.lights();
    const ViewLighting& view = view_lighting_;

    // The scene's own environment, found by the same rule the scene frame uses, only
    // to be LOOKED AT: it never lights anything here.
    auto lightView = registry.activeView<ecs::Light>();
    for (auto entity : lightView) {
        const auto& light = lightView.get(entity);
        if (!light.enabled || light.intensity <= 0.0f) continue;
        if (static_cast<ecs::LightType>(light.type) != ecs::LightType::Ambient) continue;
        if (!light.environment.isValid()) continue;
        const Environment* environment = resource_manager_.getEnvironment(light.environment);
        if (!environment) continue;
        u32 textureId = 0;
        if (environment->hasSpecular()) {
            if (Texture* atlas = resource_manager_.getTexture(environment->specular)) {
                textureId = atlas->getId();
            }
        }
        u32 panorama = 0;
        if (environment->sky.isValid()) {
            if (Texture* sky = resource_manager_.getTexture(environment->sky)) panorama = sky->getId();
        }
        scene_sky_available_ = textureId != 0 || panorama != 0;
        if (view.showSky && scene_sky_available_) {
            environment_texture_id_ = textureId;
            sky_texture_id_ = panorama;
            draw_sky_ = true;
        }
        break;
    }

    std::array<glm::vec3, 9> sh;
    neutralSkyIrradiance(sh);
    // params.x = 0: no specular atlas, so the sky is a diffuse term only.
    lights.setEnvironment(sh.data(), glm::vec4(0.0f, 1.0f, 0.0f, 0.0f),
                          glm::vec3(std::max(view.skyIntensity, 0.0f)), 0.0f);

    auto rig = [&](f32 azimuthDeg, f32 elevationDeg, f32 intensity) {
        if (intensity <= 0.0f) return;
        const f32 az = glm::radians(azimuthDeg + view.rotation);
        const f32 el = glm::radians(elevationDeg);
        // Toward the light; a directional light's aim is the way it travels.
        const glm::vec3 toLight(std::sin(az) * std::cos(el), std::sin(el), std::cos(az) * std::cos(el));
        const glm::vec3 aim = -toLight;
        GpuLight gpu;
        gpu.color = glm::vec4(1.0f, 1.0f, 1.0f, intensity);
        gpu.posDir = glm::vec4(aim.x, aim.y, 1.0f, aim.z);
        lights.addLight(gpu);
        ++light_cap_.accepted;
    };
    light_cap_.limit = MAX_LIGHTS;
    // Key from the upper left of a viewer standing on +z; the fill low on the far side.
    rig(-35.0f, 40.0f, view.keyIntensity);
    rig(145.0f, 15.0f, view.fillIntensity);
    light_cap_.requested = light_cap_.accepted;

    // Last, as in the scene path: the masks are a question about the array just filled,
    // and with none of the scene's lights in it they come back empty rather than stale.
    collectShape2D(registry, {});
    collectShadow2D(registry);
    prepareFrameScreen();
}

u32 RenderFrame::litEnvironmentTextureId() const {
    if (environment_texture_id_ != 0 || !environment_awaited_) return environment_texture_id_;
    return context_.getBlackTextureId();
}

resource::EnvironmentHandle RenderFrame::environmentOf(const ecs::Light& light) const {
    return light.environment.isValid() ? light.environment : sky_environment_;
}

bool RenderFrame::collectEnvironment(const ecs::Light& light, const glm::vec3& scale,
                                     bool withoutSun) {
    const resource::EnvironmentHandle handle = environmentOf(light);
    if (!handle.isValid()) {
        environment_awaited_ = environment_awaited_ || (sky_environment_expected_ && !light.environment.isValid());
        return false;
    }
    const Environment* environment = resource_manager_.getEnvironment(handle);
    if (!environment) return false;

    u32 textureId = 0;
    if (environment->hasSpecular()) {
        if (Texture* atlas = resource_manager_.getTexture(environment->specular)) {
            textureId = atlas->getId();
        }
    }
    const glm::vec4 params{textureId != 0 ? 1.0f : 0.0f, environment->maxRange,
                           static_cast<f32>(environment->mipCount) - 1.0f,
                           environment->faceSize};
    const auto& baked = withoutSun ? environment->skyIrradiance : environment->irradiance;
    // The diffuse half on its own: the nine coefficients carry only what a surface is lit by, and the tint the shader
    // applies (scale) covers what it reflects as well, so this light's diffuse colour goes on the coefficients alone.
    const glm::vec3 tint = linear_color_ ? math::srgbToLinear(glm::vec3{light.diffuseTint}) : glm::vec3{light.diffuseTint};
    const glm::vec3 diffuse = tint * std::max(light.diffuseScale, 0.0f);
    auto irradiance = baked;
    if (diffuse != glm::vec3(1.0f)) {
        for (glm::vec3& c : irradiance) c *= diffuse;
    }
    if (!context_.lights().setEnvironment(irradiance.data(), params, scale,
                                         glm::radians(light.environmentRotation))) {
        return false;
    }
    context_.lights().setEnvironmentGroundShade(std::clamp(environment->groundShade, 0.0f, 1.0f), environment->groundUp);
    environment_texture_id_ = textureId;
    sky_texture_id_ = 0;
    if (environment->sky.isValid()) {
        if (Texture* sky = resource_manager_.getTexture(environment->sky)) sky_texture_id_ = sky->getId();
    }
    // Only an image can be looked at directly: the nine coefficients are the sky
    // averaged over every direction, which as a background is one flat colour.
    draw_sky_ = light.drawEnvironment && (textureId != 0 || sky_texture_id_ != 0);
    return true;
}

}  // namespace esengine
