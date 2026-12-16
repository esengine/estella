// Kept state made inside tracked() records the sources it read and is stale once one moves (core/Derived.hpp); the render
// origin is such a source, current again when a nested draw puts it back.

#include "esengine/core/Derived.hpp"
#include "esengine/renderer/RenderOrigin.hpp"

#include <cstdio>
#include <string>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

namespace {
struct Counter final : Source {
    explicit Counter(const char* name) : Source(name) {}
    u64 revision() const override { return value; }
    u64 value = 1;
};
}  // namespace

int main() {
    {
        Counter a("a"), b("b");
        const Inputs made = tracked([&] { readSource(a); });
        CHECK(made.reads(a) && !made.reads(b), "state records the sources it read and no others");
        b.value++;
        CHECK(!made.stale(), "a source it did not read moving leaves it current");
        a.value++;
        CHECK(made.stale(), "a source it read moving makes it stale");
        CHECK(made.changed().size() == 1 && std::string(made.changed()[0]) == "a", "and names that source");
    }
    {
        Counter a("a");
        readSource(a);
        CHECK(true, "reading outside any state records nothing and does not fail");
    }
    {
        Counter inner("inner");
        Inputs kept;
        const Inputs outer = tracked([&] { kept = tracked([&] { readSource(inner); }); });
        CHECK(kept.reads(inner) && outer.reads(inner), "state made inside other state is read by it too");
        const Inputs reused = tracked([&] { readInputs(kept); });
        CHECK(reused.reads(inner), "and kept state used again passes on what it was made from");
    }
    {
        Counter a("a");
        Stamp stamp;
        CHECK(!stamp.current(), "a stamp never taken is not current");
        stamp.takeSource(a);
        CHECK(stamp.current(), "taken, it is current");
        a.value++;
        CHECK(!stamp.current(), "and not once what it rested on moves");
        stamp.take([&] { readSource(a); });
        CHECK(stamp.current(), "taken again, current again");
        stamp.clear();
        CHECK(!stamp.current(), "cleared, it is not current");
    }
    {
        setRenderOrigin(glm::dvec3(0.0));
        const Inputs made = tracked([&] { (void)renderOrigin(); });
        CHECK(made.reads(renderOriginSource()), "renderOrigin() reads the origin");
        {
            ScopedRenderOrigin nested(glm::dvec3(4096.0, 0.0, 0.0));
            CHECK(made.stale(), "state made at one origin is stale at another");
        }
        CHECK(!made.stale(), "and current again when the nested draw puts the origin back");
        setRenderOrigin(glm::dvec3(0.0, 0.0, 8192.0));
        CHECK(made.stale(), "a move on any axis makes it stale");
        setRenderOrigin(glm::dvec3(0.0));
    }

    std::printf("\n%s\n", g_failures ? "test_derived: FAILED" : "test_derived: all passed");
    return g_failures ? 1 : 0;
}
