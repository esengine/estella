// Things on their way along paths: that the formula for where one is gives what moving them step by step gives, and that the numbers in
// the table, which are floats and read by the vertex stage, still say it after days of running.
#include "esengine/ecs/Registry.hpp"
#include "esengine/traffic/PathTraffic.hpp"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <map>
#include <random>
#include <vector>

using namespace esengine;
using namespace esengine::traffic;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {

struct World {
    ecs::Registry registry;
    ecs::RegistrySystems<PathTraffic> worlds;
    Shared<PathTraffic> traffic = worlds.forRegistry(registry);
    Entity holder = registry.create();
    Shared<const RiderSet> shared;
    u32 set = traffic->addSet(holder, shared);

    u32 straight(f64 length, f64 speed, f64 spacing, f64 stop = -1.0, u32 samples = 3) {
        std::vector<f32> s;
        for (u32 i = 0; i < samples; ++i) {
            const f32 z = static_cast<f32>(length * i / (samples - 1));
            s.insert(s.end(), {0.0f, 0.0f, z, 0.0f, 0.0f, 0.0f, 1.0f});
        }
        return traffic->addPath(s, length, speed, spacing, stop);
    }
};

/** What the vertex stage works out for the item in @p slot of @p set, in floats and from the table alone. */
f32 shownAlong(const RiderSet& set, u32 slot) {
    const glm::vec4* t = set.table->texels->data();
    const f64 clock = set.table->clock;
    const f32 whole = static_cast<f32>(std::floor(clock)), rest = static_cast<f32>(clock - std::floor(clock));
    const glm::vec4 item = t[set.first + slot];
    const auto path = static_cast<u32>(item.x);
    const glm::vec4 a = t[path], b = t[path + 1], c = t[path + 2];
    const f32 went = b.x * ((whole - c.x) + (rest - c.y));
    const f32 queued = b.y - (item.y - b.z) * a.w - std::clamp(c.z - went, 0.0f, c.z);
    return std::min(b.w + went - item.z, queued);
}

/** The items of one path moved a step at a time, front first: each as far as its speed takes it, the stop or the one before it allows. */
struct Stepped {
    f64 speed, spacing, stop;
    std::vector<std::pair<u32, f64>> items;
    void run(f64 seconds) {
        f64 limit = stop;
        for (auto& [id, at] : items) {
            at = std::min(at + speed * seconds, limit);
            limit = at - spacing;
        }
    }
};

void testAgainstSteps() {
    World w;
    std::mt19937 random(7);
    const auto unit = [&] { return static_cast<f64>(random() % 100000) / 100000.0; };
    std::vector<Stepped> stepped;
    std::vector<u32> paths;
    for (u32 i = 0; i < 12; ++i) {
        stepped.push_back({0.5 + 3.0 * unit(), 0.2 + 0.4 * unit(), 6.0 + 20.0 * unit(), {}});
        paths.push_back(w.straight(stepped.back().stop + 1.0, stepped.back().speed, stepped.back().spacing, stepped.back().stop));
    }
    f64 clock = 0.0, worst = 0.0, worstShown = 0.0;
    u32 entered = 0, refused = 0, wrongly = 0, middle = 0;
    for (u32 step = 0; step < 6000; ++step) {
        const f64 dt = 0.001 + 0.05 * unit();
        clock += dt;
        w.traffic->setClock(clock, clock);
        for (auto& s : stepped) s.run(dt);
        const u32 p = random() % paths.size();
        Stepped& s = stepped[p];
        const f64 what = unit();
        if (what < 0.55) {
            const f64 at = unit() < 0.6 ? 0.0 : unit() * s.stop;
            usize place = 0;
            while (place < s.items.size() && s.items[place].second >= at) ++place;
            const f64 before = place > 0 ? s.items[place - 1].second - at : 1e9;
            const f64 after = place < s.items.size() ? at - s.items[place].second : 1e9;
            const f64 room = std::min(before, after);
            const u32 id = w.traffic->enter(paths[p], w.set, at, 0xFFFFFF);
            // Between the spacing and the slack it allows, either answer is right; the steps have no slack, so they say no.
            if (id != 0 && room < s.spacing) {
                if (room < s.spacing * 0.98) ++wrongly;
                w.traffic->leave(id);
            } else if (id != 0) {
                s.items.insert(s.items.begin() + static_cast<std::ptrdiff_t>(place), {id, at});
                ++entered;
            } else {
                if (room >= s.spacing * 1.000001) ++wrongly;
                ++refused;
            }
        } else if (what < 0.8 && !s.items.empty() && s.items.front().second > s.stop - 1e-9) {
            w.traffic->leave(s.items.front().first);
            s.items.erase(s.items.begin());
        } else if (what < 0.85 && !s.items.empty()) {
            const usize at = random() % s.items.size();
            w.traffic->leave(s.items[at].first);
            s.items.erase(s.items.begin() + static_cast<std::ptrdiff_t>(at));
            ++middle;
        } else if (what < 0.88) {
            s.speed = unit() < 0.3 ? 0.0 : 0.5 + 3.0 * unit();
            w.traffic->setSpeed(paths[p], s.speed);
        }
        std::map<u32, f64> at;
        for (usize i = 0; i < stepped.size(); ++i) {
            u32 id = w.traffic->front(paths[i]);
            for (const auto& [item, z] : stepped[i].items) {
                if (id != item) ++wrongly;
                worst = std::max(worst, std::abs(w.traffic->distanceOf(item) - z));
                at[item] = z;
                id = w.traffic->behind(id);
            }
            if (id != 0) ++wrongly;
        }
        if (w.shared->count != at.size()) ++wrongly;
        std::vector<f64> shown, real;
        for (u32 slot = 0; slot < w.shared->count; ++slot) shown.push_back(shownAlong(*w.shared, slot));
        for (const auto& [item, z] : at) real.push_back(z);
        std::sort(shown.begin(), shown.end());
        std::sort(real.begin(), real.end());
        for (usize i = 0; i < shown.size() && i < real.size(); ++i) worstShown = std::max(worstShown, std::abs(shown[i] - real[i]));
    }
    std::printf("      %u entered, %u refused, %u taken from the middle, worst %.2e m, worst shown %.2e m\n",
                entered, refused, middle, worst, worstShown);
    CHECK(entered > 500 && refused > 100 && middle > 50, "the run has items coming, being refused, and taken from the middle");
    CHECK(wrongly == 0, "the same items are let in, in the same order, as moving them step by step");
    CHECK(worst < 1e-6, "every item stands where moving it step by step puts it");
    CHECK(worstShown < 1e-3, "and so do the floats the vertex stage reads");
}

void testNothingWrittenWhileMoving() {
    World w;
    const u32 path = w.straight(100.0, 2.0, 0.5);
    for (u32 i = 0; i < 50; ++i) w.traffic->enter(path, w.set, 100.0 - i, 0xFFFFFF);
    const u64 before = w.traffic->table()->texels->revision();
    for (u32 i = 1; i <= 600; ++i) w.traffic->setClock(i / 60.0, i / 60.0);
    CHECK(w.traffic->table()->texels->revision() == before, "ten seconds of a moving belt write nothing");
    w.traffic->table()->texels->forget();
    w.traffic->leave(w.traffic->front(path));
    u32 texels = 0;
    w.traffic->table()->texels->drain([&](u32, u32 rows, u32 from, u32 to) { texels += rows * (to - from); });
    CHECK(texels != 0 && texels <= TexelMirror::WIDTH, "the front one leaving writes within one row");
}

void testQueueFollows() {
    World w;
    const u32 path = w.straight(10.0, 1.0, 1.0);
    std::vector<u32> items;
    for (u32 i = 0; i < 4; ++i) items.push_back(w.traffic->enter(path, w.set, 9.0 - i, 0xFFFFFF));
    w.traffic->setClock(20.0, 20.0);
    CHECK(w.traffic->arrivalOf(path) == 20.0, "the front one is there");
    CHECK(w.traffic->distanceOf(items[0]) == 10.0 && w.traffic->distanceOf(items[3]) == 7.0, "a queue stands a spacing apart from the stop back");
    w.traffic->leave(items[0]);
    CHECK(w.traffic->distanceOf(items[1]) == 9.0 && w.traffic->distanceOf(items[3]) == 7.0, "the front one leaving moves nobody at once");
    CHECK(w.traffic->arrivalOf(path) == 21.0, "the next one will be when it has come up");
    w.traffic->setClock(20.5, 20.5);
    CHECK(std::abs(w.traffic->distanceOf(items[1]) - 9.5) < 1e-9 && std::abs(w.traffic->distanceOf(items[3]) - 7.5) < 1e-9,
          "the queue comes up at the path's speed, all of it together");
    w.traffic->setClock(20.75, 20.6);
    // The last one took the slot of the one that left.
    CHECK(std::abs(shownAlong(*w.shared, 0) - 7.6f) < 1e-4f && std::abs(w.traffic->distanceOf(items[3]) - 7.75) < 1e-9,
          "what happens and what is shown may be a tick apart");
    w.traffic->setClock(30.0, 30.0);
    CHECK(w.traffic->distanceOf(items[1]) == 10.0 && w.traffic->distanceOf(items[3]) == 8.0, "and stands again");
    CHECK(w.traffic->enter(path, w.set, 7.5, 0xFFFFFF) == 0, "there is no room between two that stand a spacing apart");
    CHECK(w.traffic->enter(path, w.set, 7.0, 0xFFFFFF) != 0, "there is behind the last");
    w.traffic->setSpeed(path, 0.0);
    w.traffic->leave(items[1]);
    w.traffic->setClock(40.0, 40.0);
    CHECK(w.traffic->distanceOf(items[2]) == 9.0, "a path that stands still moves no queue up");
    CHECK(std::isinf(w.traffic->arrivalOf(path)) && std::isinf(w.traffic->arrivalOf(0)), "and nothing arrives on it");
}

void testDays() {
    World w;
    const u32 path = w.straight(40.0, 3.7, 0.45);
    // Two days, a look a second and never on the second: whole numbers would be exact whatever they were counted from.
    f64 worst = 0.0;
    std::vector<u32> items;
    for (u32 second = 0; second < 172800; ++second) {
        const f64 clock = second + std::fmod(second * 0.6180339887, 1.0);
        w.traffic->setClock(clock, clock);
        if (!items.empty() && w.traffic->distanceOf(items.front()) >= 40.0) {
            w.traffic->leave(items.front());
            items.erase(items.begin());
        }
        if (second % 3 != 0) if (const u32 id = w.traffic->enter(path, w.set, 0.0, 0xFFFFFF)) items.push_back(id);
        if (second % 97 != 0) continue;
        std::vector<f64> shown, real;
        for (u32 slot = 0; slot < w.shared->count; ++slot) shown.push_back(shownAlong(*w.shared, slot));
        for (const u32 id : items) real.push_back(w.traffic->distanceOf(id));
        std::sort(shown.begin(), shown.end());
        std::sort(real.begin(), real.end());
        for (usize i = 0; i < real.size(); ++i) worst = std::max(worst, std::abs(shown[i] - real[i]));
    }
    std::printf("      worst shown after two days %.2e m\n", worst);
    CHECK(worst > 0.0 && worst < 1e-3, "two days on, the floats still say where everything is to a millimetre");
}

void testSets() {
    World w;
    const u32 path = w.straight(1000.0, 1.0, 0.1), other = w.straight(5.0, 1.0, 0.1);
    Shared<const RiderSet> second;
    const Entity crates = w.registry.create();
    const u32 crate = w.traffic->addSet(crates, second);
    std::vector<u32> items;
    for (u32 i = 0; i < 300; ++i) items.push_back(w.traffic->enter(path, i % 3 == 0 ? crate : w.set, 900.0 - i, i));
    bool right = w.shared->count == 200 && second->count == 100;
    for (u32 i = 0; i < 300; i += 7) { w.traffic->leave(items[i]); items[i] = 0; }
    std::vector<u32> colours;
    for (const RiderSet* set : {w.shared.get(), second.get()}) {
        for (u32 slot = 0; slot < set->count; ++slot) {
            const auto colour = static_cast<u32>(set->table->texels->data()[set->first + slot].w);
            colours.push_back(colour);
            right = right && (colour % 3 == 0) == (set == second.get()) && colour % 7 != 0;
        }
    }
    std::sort(colours.begin(), colours.end());
    right = right && std::adjacent_find(colours.begin(), colours.end()) == colours.end() && colours.size() == 300 - 43;
    CHECK(right, "a set keeps its own items side by side as they come and go");
    CHECK(w.shared->bounds.hi.z == 1000.0f && second->boxes.size() == 1, "a set's box holds the paths its items are on");
    u32 changed = 0;
    w.traffic->takeChanged([&](Entity, bool) { ++changed; });
    CHECK(changed == 2, "both sets changed");
    w.traffic->enter(other, crate, 0.0, 0);
    changed = 0;
    w.traffic->takeChanged([&](Entity e, bool lost) { changed += e == crates && !lost ? 1 : 10; });
    CHECK(changed == 1, "then only the one an item came to");
    w.traffic->setClock(1.0, 1.0);
    changed = 0;
    w.traffic->takeChanged([&](Entity, bool) { ++changed; });
    CHECK(changed == 2, "and both when the clock moves");
    w.registry.destroy(crates);
    CHECK(w.traffic->itemCount() == w.shared->count && w.traffic->countOn(other) == 0, "a set's items go with its entity");
    CHECK(w.traffic->distanceOf(items[3]) < 0.0 && !w.traffic->leave(items[3]), "a name of one that is gone names nothing");
    w.traffic->removePath(path);
    CHECK(w.traffic->itemCount() == 0 && w.shared->count == 0 && w.traffic->pathCount() == 1, "a path's items go with it");
    bool lostOne = false;
    w.traffic->takeChanged([&](Entity e, bool lost) { lostOne = e == w.holder && lost; });
    CHECK(lostOne && w.shared->boxes.empty(), "and the sets that had been on it say so");
}

void testRefusals() {
    World w;
    const f32 one[7] = {0, 0, 0, 0, 0, 0, 1};
    CHECK(w.traffic->addPath(one, 1.0, 1.0, 1.0, -1.0) == 0, "one sample is no path");
    const f32 two[14] = {0, 0, 0, 0, 0, 0, 1, 0, 0, NAN, 0, 0, 0, 1};
    CHECK(w.traffic->addPath(two, 1.0, 1.0, 1.0, -1.0) == 0, "nor are samples that are no numbers");
    const u32 path = w.straight(1.0, 1.0, 0.5);
    CHECK(w.traffic->enter(path, 0, 0.0, 0) == 0 && w.traffic->enter(0, w.set, 0.0, 0) == 0, "an item needs a path and a set");
}

}  // namespace

int main() {
    testAgainstSteps();
    testNothingWrittenWhileMoving();
    testQueueFollows();
    testDays();
    testSets();
    testRefusals();
    std::printf("%s (%d failure%s)\n", g_failures ? "FAILED" : "PASSED", g_failures, g_failures == 1 ? "" : "s");
    return g_failures ? 1 : 0;
}
