/**
 * @file    test_occlusion_view.cpp
 * @brief   What an occluder hides and — the half that matters — what it must not.
 *
 * A pixel gate says a frame drew too much; only this says whether the coverage,
 * the depth order, the orientation or the near plane is what broke. Every claim
 * runs against BOTH depth conventions the engine's matrices arrive in (the SDK
 * builds GL clip volumes, glm here is compiled zero-to-one), because nothing in
 * OcclusionView may read a depth as anything but "farther than" another.
 */

#include "esengine/renderer/frame/OcclusionView.hpp"

#include <glm/gtc/matrix_transform.hpp>

#include <cmath>
#include <cstdio>
#include <limits>
#include <vector>

using namespace esengine;

static int g_failures = 0;
static const char* g_convention = "";
#define CHECK(cond, msg)                                                          \
    do {                                                                          \
        if (!(cond)) { std::printf("FAIL: [%s] %s\n", g_convention, msg); ++g_failures; } \
        else { std::printf("ok:   [%s] %s\n", g_convention, msg); }               \
    } while (0)

/** A camera at the origin looking down -Z, which is what every scene here means. */
static glm::mat4 view() {
    return glm::lookAt(glm::vec3(0.0f), glm::vec3(0.0f, 0.0f, -1.0f), glm::vec3(0.0f, 1.0f, 0.0f));
}

/** glm's own projection — zero-to-one here, since that is how it is compiled. */
static glm::mat4 zeroToOneVP() {
    return glm::perspective(glm::radians(60.0f), 1.0f, 1.0f, 10000.0f) * view();
}

/**
 * The projection the SDK ships (sdk/src/math/mat4.ts), cell for cell: near maps
 * to -1. Written out rather than taken from glm because glm is compiled the other
 * way here, and the convention IS what this pair of runs is about.
 */
static glm::mat4 glVP(f32 near = 1.0f, f32 far = 10000.0f) {
    const f32 f = 1.0f / std::tan(glm::radians(60.0f) * 0.5f);
    const f32 nf = near - far;
    glm::mat4 p(0.0f);
    p[0][0] = f;
    p[1][1] = f;
    p[2][2] = (far + near) / nf;
    p[2][3] = -1.0f;
    p[3][2] = (2.0f * far * near) / nf;
    return p * view();
}

static constexpr glm::quat kNoTurn(1.0f, 0.0f, 0.0f, 0.0f);

/** A wall 100 wide and 200 tall, 100 in front of the eye: it fills the screen
 *  vertically and a little over half of it across. */
static void addWall(OcclusionView& v) {
    CHECK(v.addBox({0.0f, 0.0f, -100.0f}, kNoTurn, {30.0f, 60.0f, 5.0f}), "the wall is taken");
}

static void testNothingDeclared(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    v.finish();
    CHECK(v.empty(), "a view with no occluder blocks nothing");
    CHECK(!v.hidden({0.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}),
          "and hides nothing standing in front of the camera");
}

static void testBehindAndBeside(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    addWall(v);
    v.finish();
    CHECK(v.boxes() == 1, "one declared box is one taken box");

    CHECK(v.hidden({0.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}),
          "what stands squarely behind the wall is hidden");
    CHECK(!v.hidden({150.0f, 0.0f, -300.0f}, {10.0f, 10.0f, 10.0f}),
          "what stands beside it is drawn");
    // Overlapping the wall's edge: part of it is blocked and part is not, and a
    // cull that answers for the majority is a cull that removes what can be seen.
    CHECK(!v.hidden({100.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}),
          "what straddles its edge is drawn");
}

static void testDepthOrder(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    addWall(v);
    v.finish();
    // The same footprint as the hidden one, on the near side. Only the depth
    // separates them, which is the whole difference between a cull and a mask.
    CHECK(!v.hidden({0.0f, 0.0f, -60.0f}, {5.0f, 5.0f, 5.0f}),
          "what stands in FRONT of the wall is drawn");
    CHECK(!v.hidden({0.0f, 0.0f, -100.0f}, {30.0f, 60.0f, 5.0f}),
          "the wall does not hide itself");
}

/** Which face of a solid box is the one that blocks: the NEAR one. Everything
 *  past it is either inside the wall or behind it, and neither is seen. */
static void testBlockedAtTheNearFace(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    // Thick: forty units of wall between its two faces, which is where the two
    // answers differ and the only place they can be told apart.
    v.addBox({0.0f, 0.0f, -100.0f}, kNoTurn, {30.0f, 60.0f, 20.0f});
    v.finish();
    CHECK(v.hidden({0.0f, 0.0f, -100.0f}, {2.0f, 2.0f, 2.0f}),
          "what stands inside the wall's own thickness is hidden");
    CHECK(!v.hidden({0.0f, 0.0f, -75.0f}, {2.0f, 2.0f, 2.0f}),
          "what stands just in front of its near face is drawn");
}

static void testTooSmallToHide(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    // Two units across at a hundred out: less than a texel of the grid, so it
    // covers no texel WHOLE and may claim none.
    v.addBox({0.0f, 0.0f, -100.0f}, kNoTurn, {1.0f, 1.0f, 1.0f});
    v.finish();
    CHECK(!v.hidden({0.0f, 0.0f, -300.0f}, {2.0f, 2.0f, 2.0f}),
          "an occluder finer than the grid hides nothing");
}

/** The world x that lands at @p ndc across, seen from @p depth away. */
static f32 worldX(f32 ndc, f32 depth) {
    return ndc * std::tan(glm::radians(30.0f)) * depth;
}

/**
 * The half-texel every claim here is built on: a texel the occluder covers only
 * PART of stays open. Written against the grid's own grain rather than a round
 * number, because the defect it guards is exactly one texel wide — an object
 * standing just past a wall's edge, inside the texel that edge runs through.
 */
static void testPartlyCoveredTexelStaysOpen(const glm::mat4& vp) {
    const f32 texel = 2.0f / static_cast<f32>(OcclusionView::kSize);
    // A wall filling everything left of a line 60% of the way through one texel.
    // Thin, so the silhouette is the near face and the edge lands where it is put.
    const f32 edge = worldX(0.6f * texel, 99.5f);
    OcclusionView v;
    v.begin(vp);
    CHECK(v.addBox({(edge - 4000.0f) * 0.5f, 0.0f, -100.0f}, kNoTurn,
                   {(edge + 4000.0f) * 0.5f, 4000.0f, 0.5f}),
          "the half-covering wall is taken");
    v.finish();

    // Past the wall's edge but not past the texel it runs through. A raster that
    // claimed the whole texel would make this vanish standing in the open.
    const f32 beyond = worldX(0.8f * texel, 300.0f);
    const f32 sliver = worldX(0.1f * texel, 300.0f);
    CHECK(!v.hidden({beyond, 0.0f, -300.0f}, {sliver, sliver, sliver}),
          "an object just past a wall's edge, inside the same texel, is drawn");
    // Two texels in, where the coverage is whole whichever way the rim is read.
    CHECK(v.hidden({worldX(-2.0f * texel, 300.0f), 0.0f, -300.0f}, {sliver, sliver, sliver}),
          "and the same object well behind the wall is not");
}

static void testTurnedIsNotItsBoundingBox(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    // A wall turned 45 degrees: a diamond on screen, reaching 70 out along each
    // axis and only 35 along the diagonal. Its bounding box claims the whole 70
    // square — the corners the wall does not fill.
    const glm::quat turn = glm::angleAxis(glm::radians(45.0f), glm::vec3(0.0f, 0.0f, 1.0f));
    CHECK(v.addBox({0.0f, 0.0f, -200.0f}, turn, {50.0f, 50.0f, 5.0f}), "the turned wall is taken");
    v.finish();
    CHECK(v.hidden({0.0f, 0.0f, -400.0f}, {10.0f, 10.0f, 10.0f}),
          "a turned wall still hides what is behind its middle");
    // Twice the diamond's diagonal reach and well inside its bounding box — the
    // one place the two answers differ, so it is the only place worth asking.
    CHECK(!v.hidden({110.0f, 110.0f, -400.0f}, {10.0f, 10.0f, 10.0f}),
          "but not what is behind a corner its bounding box would have claimed");
}

static void testEyeInsideAndNearPlane(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    // A box the camera stands inside would call every ray blocked — including the
    // rays reaching what is in front of the player.
    CHECK(!v.addBox({0.0f, 0.0f, 0.0f}, kNoTurn, {50.0f, 50.0f, 50.0f}),
          "a box the eye is inside is refused");
    CHECK(!v.addBox({0.0f, 0.0f, -100.0f}, kNoTurn, {50.0f, 50.0f, 200.0f}),
          "a box reaching behind the eye is refused");
    v.finish();
    CHECK(v.empty(), "a view left with no taken box blocks nothing");
    CHECK(!v.hidden({0.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}),
          "so everything in front of the camera is drawn");
}

static void testOrderDoesNotMatter(const glm::mat4& vp) {
    // Two walls, one nearer and one farther, declared each way round. Combining
    // them keeps the NEAREST, which no iteration order may change.
    const glm::vec3 nearWall(0.0f, 0.0f, -100.0f), farWall(0.0f, 0.0f, -200.0f);
    OcclusionView a, b;
    a.begin(vp);
    a.addBox(nearWall, kNoTurn, {30.0f, 60.0f, 5.0f});
    a.addBox(farWall, kNoTurn, {60.0f, 120.0f, 5.0f});
    a.finish();
    b.begin(vp);
    b.addBox(farWall, kNoTurn, {60.0f, 120.0f, 5.0f});
    b.addBox(nearWall, kNoTurn, {30.0f, 60.0f, 5.0f});
    b.finish();

    const glm::vec3 between(0.0f, 0.0f, -150.0f), behind(0.0f, 0.0f, -300.0f);
    const glm::vec3 half(10.0f);
    CHECK(a.hidden(between, half) == b.hidden(between, half)
          && a.hidden(behind, half) == b.hidden(behind, half),
          "the order the boxes arrive in changes no answer");
    CHECK(a.hidden(between, half), "the nearer wall hides what stands between them");
}

static void testReopening(const glm::mat4& vp) {
    OcclusionView v;
    v.begin(vp);
    addWall(v);
    v.finish();
    CHECK(v.hidden({0.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}), "hidden while the wall stands");
    // The next camera of the same frame: the grid is this view's, and a wall left
    // over from the last one would hide what this one can see.
    v.begin(vp);
    v.finish();
    CHECK(v.empty() && !v.hidden({0.0f, 0.0f, -300.0f}, {20.0f, 20.0f, 20.0f}),
          "and drawn again for the next view, which declared none");
}

static void testCoarserGridHidesLess(const glm::mat4& vp) {
    const f32 x0 = worldX(0.03f, 99.5f), x1 = worldX(0.096f, 99.5f);
    const glm::vec3 centre{(x0 + x1) * 0.5f, (x0 + x1) * 0.5f, -100.0f};
    const glm::vec3 half{(x1 - x0) * 0.5f, (x1 - x0) * 0.5f, 0.5f};
    const f32 a = worldX(0.04f, 300.0f), b = worldX(0.055f, 300.0f);
    const glm::vec3 behind{(a + b) * 0.5f, (a + b) * 0.5f, -300.0f};
    const glm::vec3 small{(b - a) * 0.5f, (b - a) * 0.5f, (b - a) * 0.5f};

    OcclusionView v;
    CHECK(v.size() == OcclusionView::kSize, "the grid starts at its full size");
    v.begin(vp);
    v.addBox(centre, kNoTurn, half);
    v.finish();
    CHECK(v.hidden(behind, small), "on the full grid a wall two texels across hides what is squarely behind it");

    v.setSize(32);
    CHECK(v.size() == 32, "the grid takes the size it is given");
    v.begin(vp);
    v.addBox(centre, kNoTurn, half);
    v.finish();
    CHECK(!v.hidden(behind, small), "on a grid half as fine the same wall covers no texel whole and hides nothing");

    v.setSize(16);
    v.begin(vp);
    addWall(v);
    v.finish();
    CHECK(v.hidden({0.0f, 0.0f, -300.0f}, {2.0f, 2.0f, 2.0f}), "a wide wall still hides what is behind it on the coarsest grid");

    v.setSize(48);
    CHECK(v.size() == 32, "a size between two powers of two is the one below");
    v.setSize(1000);
    CHECK(v.size() == OcclusionView::kSize, "and no grid is larger than the one it is stored in");
}

/**
 * A grid of what a frame drew: a wall across the middle third of the view at 100, nothing (the sky) elsewhere — each
 * block its farthest depth, in the clip depth @p vp writes.
 */
static std::vector<f32> wallGrid(const glm::mat4& vp, u32 side) {
    const glm::vec4 c = vp * glm::vec4(0.0f, 0.0f, -100.0f, 1.0f);
    std::vector<f32> grid(static_cast<usize>(side) * side, 1.0f);
    for (u32 y = side / 3; y < side - side / 3; ++y) {
        for (u32 x = side / 3; x < side - side / 3; ++x) grid[static_cast<usize>(y) * side + x] = c.z / c.w;
    }
    return grid;
}

static void testDepthGrid(const glm::mat4& vp) {
    const u32 side = OcclusionView::kSize;
    const std::vector<f32> grid = wallGrid(vp, side);
        {
        OcclusionView v;
        v.begin(vp);
        CHECK(v.addDepthGrid(grid.data(), side, vp, 0.0f) > 0, "a drawn frame blocks texels of the grid");
        v.finish();
        CHECK(v.hidden({0.0f, 0.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "what stands behind what the frame drew is hidden");
        CHECK(!v.hidden({0.0f, 0.0f, -60.0f}, {5.0f, 5.0f, 5.0f}), "what stands in front of it is drawn");
        CHECK(!v.hidden({0.0f, 150.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "what stands where the frame drew only sky is drawn");
    }
    {
        // Turned a little: the wall is where it was in the world, only seen from a turned eye.
        const glm::mat4 turned = vp * glm::rotate(glm::mat4(1.0f), glm::radians(5.0f), glm::vec3(0.0f, 1.0f, 0.0f));
        OcclusionView v;
        v.begin(turned);
        v.addDepthGrid(grid.data(), side, vp, 0.0f);
        v.finish();
        CHECK(v.hidden({0.0f, 0.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "a turned eye still finds the wall in the world");
    }
    {
        // Something that moves stood in the middle of the wall when the frame was drawn: those blocks are not taken.
        std::vector<u8> movers(static_cast<usize>(side) * side, 0);
        for (u32 y = side / 2 - 2; y < side / 2 + 2; ++y) {
            for (u32 x = side / 2 - 2; x < side / 2 + 2; ++x) movers[static_cast<usize>(y) * side + x] = 1;
        }
        OcclusionView v;
        v.begin(vp);
        v.addDepthGrid(grid.data(), side, vp, 0.0f, movers.data());
        v.finish();
        CHECK(!v.hidden({0.0f, 0.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "what stood behind a mover is drawn");
        CHECK(v.hidden({-20.0f, 0.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "what stands behind the still part of the wall is hidden");
    }
    {
        OcclusionView v;
        v.begin(vp);
        // The blocks at 100 are about 3.6 wide; an eye that moved 10 cannot trust any of them.
        CHECK(v.addDepthGrid(grid.data(), side, vp, 10.0f) == 0, "an eye that moved more than half a block blocks nothing");
        v.finish();
        CHECK(!v.hidden({0.0f, 0.0f, -300.0f}, {5.0f, 5.0f, 5.0f}), "and hides nothing");
    }
}

static void testDepthGridKeepsItsSourceSurface(const glm::mat4& vp) {
    const u32 side = OcclusionView::kSize;
    const glm::vec4 clip = vp * glm::vec4(0.0f, 0.0f, -400.0f, 1.0f);
    // GPU device projection and raster rounding can put the copied depth a
    // few depth steps ahead of an independently projected CPU bound.
    const f32 copied = clip.z / clip.w - 3.0f * std::numeric_limits<f32>::epsilon();
    const std::vector<f32> grid(static_cast<usize>(side) * side, copied);
    OcclusionView v;
    v.begin(vp);
    CHECK(v.addDepthGrid(grid.data(), side, vp, 0.0f) > 0, "the copied plane still supplies occlusion");
    v.finish();
    CHECK(!v.hidden({0.0f, 0.0f, -402.5f}, {20.0f, 20.0f, 2.5f}), "a plane cannot hide its own bound after depth rounding");
    CHECK(v.hidden({0.0f, 0.0f, -410.0f}, {20.0f, 20.0f, 2.5f}), "a separated bound still hides behind the copied plane");
}

static void testJitteredDepthGridEdge(const glm::mat4& vp) {
    const u32 side = OcclusionView::kSize;
    const glm::mat4 raster = jitterViewProjection(vp, {0.75f / side, 0.0f});
    const glm::vec4 clip = raster * glm::vec4(0.0f, 0.0f, -100.0f, 1.0f);
    std::vector<f32> grid(static_cast<usize>(side) * side, 1.0f);
    for (u32 y = 0; y < side; ++y) {
        for (u32 x = 0; x <= side / 2; ++x) grid[static_cast<usize>(y) * side + x] = clip.z / clip.w;
    }
    const glm::vec3 beside(0.023f * 300.0f / vp[0][0], 0.0f, -300.0f);
    const glm::vec3 behind(-40.0f, 0.0f, -300.0f);
    const glm::vec3 half(0.1f);
    OcclusionView v;
    v.begin(vp);
    v.addDepthGrid(grid.data(), side, vp, 0.0f);
    v.finish();
    CHECK(v.hidden(beside, half), "the unshifted source would cull beside the jittered edge");
    v.begin(vp);
    v.addDepthGrid(grid.data(), side, raster, 0.0f);
    v.finish();
    CHECK(!v.hidden(beside, half), "reprojecting the raster view leaves the edge open");
    CHECK(v.hidden(behind, half), "the jittered grid still occludes the solid interior");
}

static void testLogDepthGrid() {
    g_convention = "logarithmic";
    const glm::vec4 planes(0.01f, 200000.0f, 1.0f, 0.0f);
    const glm::mat4 vp = glVP(planes.x, planes.y);
    const u32 side = OcclusionView::kSize;
    constexpr f32 wall = 100000.0f;
    const f32 depth = 2.0f * std::log(wall / planes.x) / std::log(planes.y / planes.x) - 1.0f;
    const std::vector<f32> grid(static_cast<usize>(side) * side, std::nextafter(depth, -1.0f));
    const glm::vec3 half(200.0f, 200.0f, 0.0f);
    const auto checkView = [&](const glm::mat4& target, const glm::vec4& targetPlanes, f32 eyeMoved) {
        OcclusionView v;
        v.begin(target, targetPlanes);
        CHECK(v.addDepthGrid(grid.data(), side, vp, eyeMoved, nullptr, planes) > 0, "the distant wall supplies occlusion");
        v.finish();
        CHECK(!v.hidden({0.0f, 0.0f, -80000.0f}, half), "a surface in front of the wall is drawn");
        CHECK(!v.hidden({0.0f, 0.0f, -wall}, half), "the wall does not occlude its own surface");
        CHECK(v.hidden({0.0f, 0.0f, -130000.0f}, half), "a surface behind the wall is hidden");
    };
    checkView(vp, planes, 0.0f);
    const glm::mat4 moved = vp * glm::translate(glm::mat4(1.0f), glm::vec3(-100.0f, 0.0f, 0.0f));
    checkView(moved, planes, 100.0f);
    checkView(glVP(100.0f, planes.y), {}, 0.0f);

    OcclusionView declared;
    declared.begin(vp, planes);
    CHECK(declared.addBox({0.0f, 0.0f, -wall}, kNoTurn, {30000.0f, 30000.0f, 1000.0f}),
          "a declared box can block the logarithmic view");
    declared.finish();
    CHECK(!declared.hidden({0.0f, 0.0f, -80000.0f}, half), "the declared box leaves the front surface visible");
    CHECK(declared.hidden({0.0f, 0.0f, -130000.0f}, half), "the declared box hides the rear surface");
}

static void runAll(const char* name, const glm::mat4& vp) {
    g_convention = name;
    testNothingDeclared(vp);
    testBehindAndBeside(vp);
    testDepthOrder(vp);
    testBlockedAtTheNearFace(vp);
    testTooSmallToHide(vp);
    testPartlyCoveredTexelStaysOpen(vp);
    testTurnedIsNotItsBoundingBox(vp);
    testEyeInsideAndNearPlane(vp);
    testOrderDoesNotMatter(vp);
    testReopening(vp);
    testCoarserGridHidesLess(vp);
    testDepthGrid(vp);
    testDepthGridKeepsItsSourceSurface(vp);
    testJitteredDepthGridEdge(vp);
}

int main() {
    runAll("gl", glVP());
    runAll("zero-to-one", zeroToOneVP());
    testLogDepthGrid();
    std::printf(g_failures == 0 ? "\nall occlusion claims hold\n" : "\n%d failure(s)\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
