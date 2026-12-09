// Clip-depth convention. Asserts what a frame cannot show: that the GL path is a
// literal pass-through, that the converted one maps the volume exactly, and that
// the viewpoint the shaders read does not move under the conversion.

#include "esengine/renderer/frame/FrameConstants.hpp"
#include "esengine/renderer/frame/MeshPreviewCamera.hpp"
#include "esengine/renderer/RenderOrigin.hpp"
#include "esengine/math/Math.hpp"

#include <cstdio>
#include <cmath>
#include <cstring>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

/// Clip z of a world point under @p m, after the perspective divide.
static float ndcZ(const glm::mat4& m, const glm::vec3& world) {
    const glm::vec4 clip = m * glm::vec4(world, 1.0f);
    return clip.z / clip.w;
}

static bool near(float a, float b) { return std::fabs(a - b) < 1e-5f; }

/// Same tolerance, taken against the magnitude — for a world-space coordinate,
/// where 1e-5 absolute is below what a float32 can hold at a few hundred units.
static bool nearRel(float a, float b) {
    return std::fabs(a - b) <= 1e-5f * std::fmax(1.0f, std::fmax(std::fabs(a), std::fabs(b)));
}

int main() {
    // The symmetric slab a 2D camera frames: far in both directions, which is what
    // puts content behind the camera plane at a negative clip z.
    const glm::mat4 cam = math::ortho(-100.0f, 100.0f, -100.0f, 100.0f, -1000.0f, 1000.0f);

    // The engine's own convention, stated rather than inherited from GLM's macro.
    CHECK(near(ndcZ(cam, {0, 0, 1000}), -1.0f), "engine ortho: the near edge is -1");
    CHECK(near(ndcZ(cam, {0, 0, 0}), 0.0f), "engine ortho: the middle is 0");
    CHECK(near(ndcZ(cam, {0, 0, -1000}), 1.0f), "engine ortho: the far edge is +1");

    // A device keeping the engine's range gets the matrix untouched. Bit-for-bit,
    // not approximately: this is what makes a WebGL2 build unchanged by the seam.
    const glm::mat4 gl = toClipDepthRange(cam, ClipDepthRange::MinusOneToOne);
    CHECK(std::memcmp(&gl[0][0], &cam[0][0], sizeof(glm::mat4)) == 0,
          "MinusOneToOne returns the projection bit for bit");

    // A device keeping [0,1] gets the same volume expressed in its own range, so
    // the slab's edges land on the edges rather than half of it being discarded.
    const glm::mat4 wgpu = toClipDepthRange(cam, ClipDepthRange::ZeroToOne);
    CHECK(near(ndcZ(wgpu, {0, 0, 1000}), 0.0f), "ZeroToOne: the near edge is 0");
    CHECK(near(ndcZ(wgpu, {0, 0, 0}), 0.5f), "ZeroToOne: the middle is 0.5");
    CHECK(near(ndcZ(wgpu, {0, 0, -1000}), 1.0f), "ZeroToOne: the far edge is +1");

    // The case the gate exists for: content behind an ortho camera plane is inside
    // the slab, so it must survive on a device that discards everything below 0.
    CHECK(ndcZ(cam, {0, 0, 1}) < 0.0f, "behind the camera plane is negative in [-1,1]");
    CHECK(ndcZ(wgpu, {0, 0, 1}) > 0.0f, "and is kept once converted");

    // Nothing outside the slab is let in by the conversion.
    CHECK(ndcZ(wgpu, {0, 0, 1500}) < 0.0f, "ZeroToOne still clips past the near edge");
    CHECK(ndcZ(wgpu, {0, 0, -1500}) > 1.0f, "ZeroToOne still clips past the far edge");

    // Where the eye is comes out of the matrix, and both the frame constants and
    // the CPU read it — so the conversion must not move it. Orthographic: a
    // direction pointing at the viewer.
    const glm::vec4 eyeGl = cameraFromViewProjection(cam);
    const glm::vec4 eyeWgpu = cameraFromViewProjection(wgpu);
    CHECK(near(eyeGl.x, eyeWgpu.x) && near(eyeGl.y, eyeWgpu.y)
          && near(eyeGl.z, eyeWgpu.z) && near(eyeGl.w, eyeWgpu.w),
          "the orthographic viewpoint is invariant under the conversion");

    // And perspective: an eye POINT, which divides down from a different column.
    const glm::mat4 persp = math::perspective(1.0f, 1.6f, 0.1f, 1000.0f)
                          * math::lookAt({0, 0, 300}, {0, 0, 0}, {0, 1, 0});
    const glm::vec4 pGl = cameraFromViewProjection(persp);
    const glm::vec4 pWgpu = cameraFromViewProjection(
        toClipDepthRange(persp, ClipDepthRange::ZeroToOne));
    CHECK(near(pGl.w, 1.0f) && near(pWgpu.w, 1.0f), "a perspective camera reports an eye point");
    // A POINT, so relative: a float32 keeps ~7 digits. Changing the depth row
    // leaves the perspective eye in the same place.
    CHECK(nearRel(pGl.x, pWgpu.x) && nearRel(pGl.y, pWgpu.y) && nearRel(pGl.z, pWgpu.z),
          "the perspective viewpoint is invariant under the conversion");

    const glm::vec2 jitter(0.002f, -0.003f);
    const glm::vec4 surface(4.0f, 8.0f, 280.0f, 1.0f);
    for (const auto& projection : {cam, persp}) {
        const auto raster = toClipDepthRange(jitterViewProjection(projection, jitter), ClipDepthRange::ZeroToOne);
        const glm::vec4 projected = raster * surface;
        const glm::vec4 unshifted = toClipDepthRange(projection, ClipDepthRange::ZeroToOne) * surface;
        const glm::vec2 shift = glm::vec2(projected) / projected.w - glm::vec2(unshifted) / unshifted.w;
        CHECK(near(shift.x, jitter.x) && near(shift.y, jitter.y), "raster jitter moves the depth lookup by the scene's NDC shift");
        CHECK(projected.z == unshifted.z && projected.w == unshifted.w, "raster jitter preserves depth and clip W");
        const glm::dmat4 preciseRaster(raster);
        const glm::dvec4 texel = preciseRaster * glm::dvec4(surface);
        const glm::dvec4 hit = glm::inverse(preciseRaster) * (texel / texel.w);
        const glm::dvec4 staleHit = glm::inverse(glm::dmat4(toClipDepthRange(projection, ClipDepthRange::ZeroToOne)))
                                  * (texel / texel.w);
        CHECK(glm::length(glm::dvec3(hit / hit.w) - glm::dvec3(surface)) < 1e-6
              && glm::length(glm::dvec3(staleHit / staleHit.w) - glm::dvec3(surface)) > 0.01,
              "reconstructing a displaced texel with the unshifted view misses its surface");
    }

    const glm::vec3 orbitEye{320.0f, 84.0f, -510.0f};
    const auto orbitView = math::lookAt(orbitEye, {-60.0f, 15.0f, 0.0f}, {0, 1, 0});
    const auto distant = math::perspective(0.9f, 1.3f, 750000.0f, 2e7f) * orbitView;
    for (auto range : {ClipDepthRange::MinusOneToOne, ClipDepthRange::ZeroToOne}) {
        const auto eye = cameraFromViewProjection(toClipDepthRange(distant, range));
        CHECK(eye.w == 1.0f && nearRel(eye.x, orbitEye.x) && nearRel(eye.y, orbitEye.y)
              && nearRel(eye.z, orbitEye.z), "a large near plane keeps the rotated perspective eye");
    }

    // The same model authored at different scales fills the same preview.
    const glm::vec3 lo{-0.5f, -1.0f, -0.25f}, hi{0.5f, 1.0f, 0.25f};
    const glm::vec3 orbit = glm::normalize(glm::vec3(1, 1, 2));
    const glm::mat4 preview = makeMeshPreviewCamera(lo, hi, orbit, 2.0f).viewProjection;
    for (const float scale : {0.0005f, 1000.0f}) {
        const glm::mat4 scaled = makeMeshPreviewCamera(lo * scale, hi * scale, orbit, 2.0f).viewProjection;
        const glm::mat4 scaledWgpu = toClipDepthRange(scaled, ClipDepthRange::ZeroToOne);
        bool inside = true, sameFraming = true;
        for (int corner = 0; corner < 8; ++corner) {
            const glm::vec3 point{(corner & 1) ? hi.x : lo.x,
                                  (corner & 2) ? hi.y : lo.y, (corner & 4) ? hi.z : lo.z};
            const glm::vec4 reference = preview * glm::vec4(point, 1.0f);
            const glm::vec4 scaledPoint = scaled * glm::vec4(point * scale, 1.0f);
            const float zWgpu = ndcZ(scaledWgpu, point * scale);
            inside &= scaledPoint.z > -1.0f && scaledPoint.z < 1.0f && zWgpu > 0.0f && zWgpu < 1.0f;
            sameFraming &= near(reference.x, scaledPoint.x) && near(reference.y, scaledPoint.y);
        }
        CHECK(inside, "preview clips enclose the mesh at its authored scale on both depth conventions");
        CHECK(sameFraming, "scaling the mesh preserves its framing");
    }

    // A non-centred mesh with a midpoint between representable float world positions.
    const glm::vec3 offset{1e7f, -1e7f, 1e7f};
    const glm::vec3 boundsMin{-1, -2, -3}, boundsMax{2, 2, 3};
    const auto localPreview = makeMeshPreviewCamera(boundsMin, boundsMax, orbit, 1.0f);
    const auto shiftedPreview = makeMeshPreviewCamera(boundsMin + offset, boundsMax + offset, orbit, 1.0f);
    CHECK(shiftedPreview.origin - localPreview.origin == glm::dvec3(offset),
          "preview midpoint retains sub-unit precision far from zero");
    CHECK(shiftedPreview.viewProjection == localPreview.viewProjection,
          "shifting the mesh does not change framing or orbit");
    {
        const ScopedRenderOrigin viewport{glm::dvec3(4e6, 5e6, 6e6)};
        const glm::dvec3 viewportOrigin = renderOrigin();
        {
            const ScopedRenderOrigin previewOrigin{shiftedPreview.origin};
            CHECK(rebased(boundsMin + offset) == glm::vec3(glm::dvec3(boundsMin) - localPreview.origin),
                  "preview geometry is rebased relative to its own midpoint");
        }
        CHECK(renderOrigin() == viewportOrigin, "the preview restores the viewport origin");
    }
    CHECK(renderOrigin() == glm::dvec3(0.0), "nested origin scopes restore the previous state");

    std::printf(g_failures ? "\n%d check(s) failed\n" : "\nall checks passed\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
