#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>
#include "esengine/ui/UITree.hpp"
#include "esengine/ui/UIRenderOrderSystem.hpp"
#include "esengine/ui/UIHitTestSystem.hpp"
#include "esengine/ecs/TransformSystem.hpp"

using namespace esengine;
using namespace esengine::ecs;

TEST_CASE("shallow UI rays reach a plane only within their visible segment") {
    const f32 slope = 0x1p-36f;
    PickRay ray{{-4.0f, 0.0f, -4.0f * slope}, {1.0f, 0.0f, slope}, 8.0f};
    f64 x = 0, y = 0;
    f64 distance = 0;
    REQUIRE(rayHitsPlaneZ(ray, 2.0f * slope, x, y, distance));
    CHECK(x == 2.0f);
    CHECK(y == 0.0f);
    CHECK(distance == 6.0f);
    CHECK(rayHitsPlaneZ(ray, 4.0f * slope, x, y, distance));
    CHECK(distance == 8.0f);
    CHECK_FALSE(rayHitsPlaneZ(ray, 5.0f * slope, x, y, distance));
    CHECK_FALSE(rayHitsPlaneZ(ray, -5.0f * slope, x, y, distance));
    ray.maxDistance = std::numeric_limits<f32>::quiet_NaN();
    CHECK_FALSE(rayHitsPlaneZ(ray, 2.0f * slope, x, y, distance));
    ray.maxDistance = 8.0f;
    ray.dir.z = 0.0f;
    CHECK_FALSE(rayHitsPlaneZ(ray, ray.origin.z, x, y, distance));
}

TEST_CASE("shallow UI rays reach mesh bounds at the far plane") {
    const f32 slope = 0x1p-36f;
    PickRay ray{{-4.0f, 0.0f, -4.0f * slope}, {1.0f, 0.0f, slope}, 8.0f};
    const glm::vec3 scale{-1.0f, 1.0f, 1.0f}, lo{-0.5f, -0.5f, 0.0f}, hi{0.5f, 0.5f, slope};
    for (const f32 angle : {0.0f, 0.37f}) {
        const auto rotation = glm::angleAxis(angle, glm::vec3(0, 0, 1));
        f64 distance = 0;
        REQUIRE(rayHitsOBB(ray, {4.0f, 0.0f, 4.0f * slope}, rotation, scale, lo, hi, distance));
        CHECK(distance == 8.0f);
        CHECK_FALSE(rayHitsOBB(ray, {5.0f, 0.0f, 5.0f * slope}, rotation, scale, lo, hi, distance));
        PickRay parallel = ray;
        parallel.dir.z = 0.0f;
        CHECK_FALSE(rayHitsOBB(parallel, {4.0f, 0.0f, 4.0f * slope}, rotation, scale, lo, hi, distance));
        parallel.maxDistance = std::numeric_limits<f32>::quiet_NaN();
        CHECK_FALSE(rayHitsOBB(parallel, {0.0f, 0.0f, parallel.origin.z}, rotation, scale, lo, hi, distance));
    }
}

TEST_CASE("empty and non-finite rays do not hit mesh bounds") {
    const glm::vec3 centre(0.0f), scale(1.0f), lo(-1.0f), hi(1.0f);
    const glm::quat identity(1.0f, 0.0f, 0.0f, 0.0f);
    f64 distance = 0;
    PickRay ray{centre, glm::vec3(0.0f), 100.0f};
    CHECK_FALSE(rayHitsOBB(ray, centre, identity, scale, lo, hi, distance));
    ray.dir.z = -std::numeric_limits<f32>::infinity();
    CHECK_FALSE(rayHitsOBB(ray, centre, identity, scale, lo, hi, distance));
    ray.dir.z = -1.0f;
    ray.origin.x = std::numeric_limits<f32>::quiet_NaN();
    CHECK_FALSE(rayHitsOBB(ray, centre, identity, scale, lo, hi, distance));
}

TEST_CASE("invalid mesh bounds do not become hittable after sorting their endpoints") {
    const f32 nan = std::numeric_limits<f32>::quiet_NaN();
    const glm::vec3 centre(0.0f), scale(1.0f), lo(-1.0f), hi(1.0f);
    const glm::quat identity(1.0f, 0.0f, 0.0f, 0.0f);
    const PickRay ray{{-1.0f, 0.0f, 10.0f}, {0.0f, 0.0f, -1.0f}, 10.0f};
    f64 distance = 0;
    CHECK_FALSE(rayHitsOBB(ray, centre, identity, scale, lo, {nan, hi.y, hi.z}, distance));
    CHECK_FALSE(rayHitsOBB(ray, centre, {nan, 0.0f, 0.0f, 0.0f}, scale, lo, hi, distance));
    CHECK(rayHitsOBB(ray, centre, identity, scale, lo, hi, distance));
    CHECK(distance == 9.0);
}

TEST_CASE("a narrow direction crosses the side of a rotated mesh before the far endpoint") {
    const f32 depth = 0x1p50f;
    const f32 slope = 0x1p-50f;
    const glm::quat rotation = glm::angleAxis(0.43f, glm::vec3(0, 0, 1));
    const glm::vec3 centre(0.0f), scale(1.0f), lo(-1.0f, -1.0f, 0.0f), hi(1.0f, 1.0f, 0.0f);
    const PickRay toward{
        rotation * glm::vec3(1.5f, 0.0f, depth), rotation * glm::vec3(-slope, 0.0f, -1.0f), depth};
    const PickRay away{
        rotation * glm::vec3(0.5f, 0.0f, depth), rotation * glm::vec3(slope, 0.0f, -1.0f), depth};
    f64 distance = 0;
    REQUIRE(rayHitsOBB(toward, centre, rotation, scale, lo, hi, distance));
    CHECK(distance == depth);
    CHECK_FALSE(rayHitsOBB(away, centre, rotation, scale, lo, hi, distance));
}

TEST_CASE("mirrored UI boxes keep their pivot and rotated pointer bounds") {
    CHECK_FALSE(pointInOBB(13, 17, 13, 17, 0, 8, .5f, .5f, 0, 1));
    CHECK_FALSE(pointInOBB(13, 17, 13, 17, 10, 0, .5f, .5f, 0, 1));
    for (float x : {1.0f, -1.0f}) for (float y : {1.0f, -1.0f}) {
        for (float angle : {0.0f, .7f}) {
            const auto rotation = glm::angleAxis(angle, glm::vec3(0, 0, 1));
            const auto world = [&](glm::vec2 local) {
                local *= glm::vec2(x, y);
                return glm::vec2(13, 17) + glm::vec2(local.x * std::cos(angle) - local.y * std::sin(angle),
                                                   local.x * std::sin(angle) + local.y * std::cos(angle));
            };
            for (const glm::vec2 local : {glm::vec2{-1, -3}, {5, 1}}) {
                const auto point = world(local);
                CHECK(pointInOBB(point.x, point.y, 13, 17, 10*x, 8*y, .2f, .75f, rotation.z, rotation.w));
            }
            for (const glm::vec2 local : {glm::vec2{-3, 0}, {9, 0}, {0, -7}, {0, 3}}) {
                const auto point = world(local);
                CHECK_FALSE(pointInOBB(point.x, point.y, 13, 17, 10*x, 8*y, .2f, .75f, rotation.z, rotation.w));
            }
        }
    }
}

TEST_CASE("nested canvas roots respect hierarchy instead of component insertion order") {
    for (bool nestedFirst : {false, true}) {
        Registry registry;
        auto root = registry.create(), group = registry.create(), nested = registry.create(), leaf = registry.create();
        if (nestedFirst) registry.emplace<Canvas>(nested).layer = 3;
        registry.emplace<Canvas>(root).layer = 1;
        if (!nestedFirst) registry.emplace<Canvas>(nested).layer = 3;
        for (Entity entity : {root, nested, leaf}) {
            registry.emplace<UINode>(entity); registry.emplace<Transform>(entity); registry.emplace<UIVisual>(entity);
        }
        setParent(registry, group, root);
        setParent(registry, nested, group);
        setParent(registry, leaf, nested);
        UITree tree; tree.rebuild(registry);
        REQUIRE(tree.nodes_.size() == 3);
        CHECK(tree.nodes_[0].entity == root);
        CHECK(tree.nodes_[0].parentIndex == -1);
        CHECK(tree.nodes_[1].parentIndex == 0);
        CHECK(tree.nodes_[2].parentIndex == 1);
        CHECK(tree.nodes_[0].subtree_size == 3);
        uiRenderOrderUpdate(registry);
        CHECK(registry.get<UIVisual>(root).uiOrder == 0);
        CHECK(registry.get<UIVisual>(nested).uiOrder == 1);
        CHECK(registry.get<UIVisual>(leaf).uiOrder == 2);
        CHECK(registry.get<UIVisual>(leaf).uiCullBit == 8);
        registry.remove<Canvas>(root);
        tree.rebuild(registry);
        REQUIRE(tree.nodes_.size() == 2);
        CHECK(tree.nodes_[0].entity == nested);
        registry.emplace<Canvas>(root);
        tree.rebuild(registry);
        CHECK(tree.nodes_.size() == 3);
        registry.remove<UINode>(root);
        tree.rebuild(registry);
        REQUIRE(tree.nodes_.size() == 2);
        CHECK(tree.nodes_[0].entity == nested);
    }
}

TEST_CASE("deep scene groups keep UI traversal and draw order intact") {
    Registry registry;
    auto root = registry.create();
    registry.emplace<Canvas>(root);
    registry.emplace<Transform>(root);
    registry.emplace<UINode>(root);
    auto parent = root;
    for (int i = 0; i < 50000; ++i) {
        auto child = registry.create();
        registry.emplace<Children>(parent).entities.push_back(child);
        registry.emplace<Parent>(child).entity = parent;
        parent = child;
    }
    registry.emplace<UINode>(parent);
    registry.emplace<UIVisual>(parent);
    UITree tree;
    tree.rebuild(registry);
    REQUIRE(tree.nodes_.size() == 2);
    CHECK(tree.nodes_[0].subtree_size == 2);
    CHECK(tree.nodes_[1].parentIndex == 0);
    CHECK(tree.nodes_[1].depth == 1);
    uiRenderOrderUpdate(registry);
    CHECK(registry.get<UIVisual>(parent).uiOrder == 0);
}

TEST_CASE("repeated and cyclic child links cannot duplicate UI traversal") {
    Registry registry;
    auto root = registry.create(), first = registry.create(), last = registry.create();
    registry.emplace<Canvas>(root);
    registry.emplace<Transform>(root);
    registry.emplace<UINode>(root);
    registry.emplace<UINode>(first);
    registry.emplace<UINode>(last);
    registry.emplace<UIVisual>(first);
    registry.emplace<UIVisual>(last);
    registry.emplace<Children>(root).entities = {first, first, last};
    registry.emplace<Children>(first).entities = {root};
    UITree tree;
    tree.rebuild(registry);
    REQUIRE(tree.nodes_.size() == 3);
    CHECK(tree.nodes_[1].entity == first);
    CHECK(tree.nodes_[2].entity == last);
    CHECK(tree.nodes_[0].subtree_size == 3);
    uiRenderOrderUpdate(registry);
    CHECK(registry.get<UIVisual>(first).uiOrder == 0);
    CHECK(registry.get<UIVisual>(last).uiOrder == 1);
    const auto signature = tree.structure_sig_;
    tree.rebuild(registry);
    CHECK(tree.structure_sig_ == signature);
}

TEST_CASE("wide UI subtrees preserve their full span across the 16-bit boundary") {
    Registry registry;
    auto root = registry.create();
    registry.emplace<Canvas>(root);
    registry.emplace<Transform>(root);
    registry.emplace<UINode>(root);
    auto& children = registry.emplace<Children>(root).entities;
    children.reserve(65535);
    for (int i = 0; i < 65535; ++i) {
        auto child = registry.create();
        registry.emplace<UINode>(child);
        registry.emplace<Parent>(child).entity = root;
        children.push_back(child);
    }
    UITree tree;
    tree.rebuild(registry);
    REQUIRE(tree.nodes_.size() == 65536);
    CHECK(tree.nodes_[0].subtree_size == tree.nodes_.size());
    CHECK(tree.nodes_.back().subtree_size == 1);
    children.pop_back();
    tree.rebuild(registry);
    REQUIRE(tree.nodes_.size() == 65535);
    CHECK(tree.nodes_[0].subtree_size == tree.nodes_.size());
    children.push_back(registry.create());
    registry.emplace<UINode>(children.back());
    tree.rebuild(registry);
    CHECK(tree.nodes_[0].subtree_size == 65536);
    children.push_back(registry.create());
    registry.emplace<UINode>(children.back());
    tree.rebuild(registry);
    CHECK(tree.nodes_[0].subtree_size == 65537);
}

TEST_CASE("world UI picks preserve offsets within a float-sized cell") {
    Registry registry;
    const Entity parent = registry.create();
    const Entity child = registry.create();
    registry.emplace<Transform>(parent, Transform{{100000000.0f, 0.0f, 0.0f}});
    registry.emplace<Transform>(child, Transform{{3.0f, 0.0f, 0.0f}});
    setParent(registry, child, parent);
    TransformSystem transforms;
    transforms.ensureComposed(registry);

    auto& transform = registry.get<Transform>(child);
    CHECK(pointInTransformedBox(registry, child, transform, 100000003.5, 0, 2, 2, .5f, .5f));
    CHECK_FALSE(pointInTransformedBox(registry, child, transform, 100000000.0, 0, 2, 2, .5f, .5f));
    const auto hitAt = [&](f64 x) {
        const PickRay ray{{x, 0, 10}, {0, 0, -1}};
        f64 px = 0, py = 0, distance = 0;
        return rayHitsTransformedBox(ray, registry, child, transform, 2, 2, .5f, .5f, px, py, distance);
    };
    CHECK(hitAt(100000003.5));
    CHECK_FALSE(hitAt(100000000.0));
    CHECK_FALSE(hitAt(100000004.25));
}

TEST_CASE("root UI picks use the composed world fields") {
    Registry registry;
    const Entity root = registry.create();
    auto& transform = registry.emplace<Transform>(root);
    transform.position.x = 30.0f;
    TransformSystem transforms;
    transforms.ensureComposed(registry);

    const auto hitAt = [&](f64 x) {
        const PickRay ray{{x, 0, 10}, {0, 0, -1}};
        f64 px = 0, py = 0, distance = 0;
        return rayHitsTransformedBox(ray, registry, root, transform, 2, 2, .5f, .5f, px, py, distance);
    };
    CHECK(hitAt(30.0));
    CHECK_FALSE(hitAt(0.0));
}
