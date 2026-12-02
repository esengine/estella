// A retained label's quads are clipped against the view by the engine; the text path that hands every label over each frame clips them in TS.
// Both must keep the same quads. tools/gen-retained-text-cases.mjs runs the TS one on random batches, views and models and writes what it kept
// to tests/renderer/data/retained_text_cases.txt; this runs the engine's on the same inputs. Header-only, so no engine link.
//
//   test_retained_text [path to retained_text_cases.txt]

#include "esengine/renderer/draw/RetainedText.hpp"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
    } while (0)

static std::vector<f32> floats(const std::string& line, usize skip) {
    std::istringstream in(line);
    std::string word;
    for (usize i = 0; i < skip; ++i) in >> word;
    std::vector<f32> out;
    while (in >> word) out.push_back(std::strtof(word.c_str(), nullptr));
    return out;
}

// How a batch's page is read travels with the batch: a label may draw an outline's ring and then its fill from the same page, so the mode is the
// batch's and not the label's. And what a script-side number means is pinned here, because 0 and 1 were once `sdf` = false, true.
static void checkGlyphModes() {
    CHECK(textGlyphModeFromRaw(0) == TextGlyphMode::Color && textGlyphModeFromRaw(1) == TextGlyphMode::Sdf, "0 and 1 are what the old sdf flag was");
    CHECK(textGlyphModeFromRaw(2) == TextGlyphMode::Mask && textGlyphModeFromRaw(3) == TextGlyphMode::Fill, "2 is the silhouette, 3 the fill");
    CHECK(textGlyphModeFromRaw(-1) == TextGlyphMode::Color && textGlyphModeFromRaw(4) == TextGlyphMode::Color, "a number no mode owns is the plain draw");

    const std::vector<f32> quad(RETAINED_TEXT_QUAD_FLOATS, 0.0f);
    const u16 indices[6] = {0, 1, 2, 2, 3, 0};
    RetainedTextStore store;
    store.begin(1, false, false, false, 0, 0.0f, 0.0f);
    CHECK(store.add(1, quad.data(), 4, indices, 6, 7), "a batch given no mode is accepted");
    CHECK(store.add(1, quad.data(), 4, indices, 6, 7, TextGlyphMode::Mask), "the ring of an outlined glyph");
    CHECK(store.add(1, quad.data(), 4, indices, 6, 7, TextGlyphMode::Fill), "and its fill");
    const auto& batches = store.entries().at(1).batches;
    CHECK(batches.size() == 3, "three batches");
    if (batches.size() == 3) {
        CHECK(batches[0].mode == TextGlyphMode::Color, "no mode is the plain draw, as before");
        CHECK(batches[1].mode == TextGlyphMode::Mask && batches[2].mode == TextGlyphMode::Fill, "each batch keeps its own mode, in order");
    }
    // The label's own flag is the pipeline chosen by world scale; it says nothing of what its batches draw with.
    store.begin(2, true, false, false, 0, 0.0f, 0.0f);
    store.add(2, quad.data(), 4, indices, 6, 7, TextGlyphMode::Fill);
    CHECK(store.entries().at(2).sdf && store.entries().at(2).batches.at(0).mode == TextGlyphMode::Fill, "the label's sdf and a batch's mode are separate things");
}

int main(int argc, char** argv) {
    checkGlyphModes();
    {
        RetainedTextStore store;
        for (u32 i = 0; i < 8192; ++i) store.begin(i % 2, false, false, false, 0, 0, 0);
        CHECK(!store.takeChanged([](u32) {}), "a long interval without an overlay requests a full rebuild");
        store.clear(1);
        std::vector<u32> changed;
        CHECK(store.takeChanged([&](u32 id) { changed.push_back(id); }) && changed == std::vector<u32>{1},
              "a reader resumes individual glyph invalidation after overflow");
    }
    const std::string path = argc > 1 ? argv[1] : "tests/renderer/data/retained_text_cases.txt";
    std::ifstream file(path);
    if (!file) {
        std::printf("FAIL: cannot open %s\n", path.c_str());
        return 1;
    }
    // The file is checked out with whatever line ending the checkout has; a trailing carriage return is not part of any field.
    const auto next = [&file](std::string& out) {
        const bool got = static_cast<bool>(std::getline(file, out));
        if (got && !out.empty() && out.back() == '\r') out.pop_back();
        return got;
    };
    std::string line;
    int cases = 0, none = 0, all = 0, subset = 0;
    RetainedTextClip scratch;
    while (next(line)) {
        if (line.rfind("case ", 0) != 0) continue;
        std::istringstream header(line);
        std::string word;
        u32 quads = 0;
        int planesOk = 0;
        header >> word >> quads >> planesOk;
        std::string viewLine, modelLine, xyLine, keptLine;
        next(viewLine);
        next(modelLine);
        next(xyLine);
        next(keptLine);
        const std::vector<f32> view = floats(viewLine, 1), model = floats(modelLine, 1), xy = floats(xyLine, 1);
        CHECK(view.size() == 16 && model.size() == 16 && xy.size() == quads * 4 * 2, "a case is well formed");
        if (view.size() != 16 || model.size() != 16 || xy.size() != quads * 4 * 2) continue;

        std::vector<f32> vertices(static_cast<usize>(quads) * RETAINED_TEXT_QUAD_FLOATS, 0.0f);
        std::vector<u16> indices(static_cast<usize>(quads) * 6);
        for (u32 v = 0; v < quads * 4; ++v) {
            vertices[static_cast<usize>(v) * TEXT_VERTEX_FLOATS] = xy[static_cast<usize>(v) * 2];
            vertices[static_cast<usize>(v) * TEXT_VERTEX_FLOATS + 1] = xy[static_cast<usize>(v) * 2 + 1];
        }
        for (u32 q = 0; q < quads; ++q) {
            const u16 b = static_cast<u16>(q * 4);
            const u16 quad[6] = {b, static_cast<u16>(b + 1), static_cast<u16>(b + 2), static_cast<u16>(b + 2), static_cast<u16>(b + 3), b};
            std::copy(quad, quad + 6, indices.begin() + static_cast<usize>(q) * 6);
        }
        RetainedTextStore store;
        store.begin(1, true, false, false, 0, 0.0f, 0.0f);
        CHECK(store.add(1, vertices.data(), static_cast<i32>(quads * 4), indices.data(), static_cast<i32>(quads * 6), 7), "the batch is whole quads");
        const RetainedTextBatch& batch = store.entries().at(1).batches.at(0);

        double planes[36];
        const bool ok = retainedTextClipPlanes(planes, view.data(), model.data());
        CHECK(ok == (planesOk != 0), "the planes exist when the TS planes do");
        const RetainedTextKept kept = retainedTextClip(batch, ok ? planes : nullptr, scratch);

        const std::string expected = keptLine.substr(5);
        if (expected == "none") {
            CHECK(kept == RetainedTextKept::None, "TS kept nothing, so must the engine");
            ++none;
        } else if (expected == "all") {
            CHECK(kept == RetainedTextKept::All, "TS kept every quad, so must the engine");
            ++all;
        } else {
            CHECK(kept == RetainedTextKept::Subset, "TS kept some quads, so must the engine");
            std::vector<u32> want;
            std::istringstream list(expected);
            std::string id;
            while (std::getline(list, id, ',')) want.push_back(static_cast<u32>(std::strtoul(id.c_str(), nullptr, 10)));
            std::vector<u32> got;
            for (u32 q = 0; q < quads; ++q) if (scratch.visible[q]) got.push_back(q);
            CHECK(got == want, "the same quads survive");
            // And what is copied out is those quads, in order, with their indices made to point at the copy.
            CHECK(scratch.vertices.size() == want.size() * RETAINED_TEXT_QUAD_FLOATS && scratch.indices.size() == want.size() * 6, "the copy is the survivors");
            bool copied = scratch.vertices.size() == want.size() * RETAINED_TEXT_QUAD_FLOATS && scratch.indices.size() == want.size() * 6;
            for (usize n = 0; copied && n < want.size(); ++n) {
                for (u32 i = 0; i < RETAINED_TEXT_QUAD_FLOATS; ++i) {
                    copied = copied && scratch.vertices[n * RETAINED_TEXT_QUAD_FLOATS + i] == vertices[static_cast<usize>(want[n]) * RETAINED_TEXT_QUAD_FLOATS + i];
                }
                for (u32 i = 0; i < 6; ++i) {
                    copied = copied && scratch.indices[n * 6 + i] == indices[static_cast<usize>(want[n]) * 6 + i] - want[n] * 4 + n * 4;
                }
            }
            CHECK(copied, "the survivors' vertices and re-based indices are copied whole");
            ++subset;
        }
        ++cases;
    }
    // Which glyph pipeline an automatic label gets at a world scale: the same table is pinned on the script side (ui-text-retained.test.ts).
    {
        const struct { f32 scale; bool sdf; } table[] = {
        {1.0f, false},
        {1.02f, false},
        {0.98f, false},
        {1.021f, true},
        {0.97f, true},
        {2.0f, true},
        {0.5f, true},
        {0.0f, false},
        {-1.0f, false},
        {INFINITY, false}, {NAN, false}
        };
        bool same = true;
        for (const auto& row : table) same = same && retainedTextAutoIsSdf(row.scale) == row.sdf;
        CHECK(same, "the automatic glyph pipeline follows the world scale as the script says");
    }
    // A pop-in scaling 0.8 -> 1.05 -> 1: SDF as soon as it leaves 1:1, and back to bitmaps only once it has stayed there.
    {
        RetainedText text;
        text.autoKind = true;
        text.sdf = false;
        CHECK(!retainedTextAutoKindStale(text, 1.0f, 0.0f), "a bitmap label at 1:1 stays");
        CHECK(retainedTextAutoKindStale(text, 0.8f, 0.0f), "leaving 1:1 goes to SDF at once");
        text.sdf = true;
        CHECK(!retainedTextAutoKindStale(text, 1.05f, 0.1f), "an SDF label away from 1:1 stays");
        CHECK(!retainedTextAutoKindStale(text, 1.0f, 0.2f), "passing 1:1 mid-animation does not switch");
        CHECK(!retainedTextAutoKindStale(text, 1.03f, 0.25f), "leaving again resets the wait");
        CHECK(!retainedTextAutoKindStale(text, 1.0f, 0.3f), "back at 1:1 starts the wait over");
        CHECK(!retainedTextAutoKindStale(text, 1.0f, 0.3f + RETAINED_TEXT_BITMAP_SETTLE_SECONDS * 0.9f), "not yet settled");
        CHECK(retainedTextAutoKindStale(text, 1.0f, 0.3f + RETAINED_TEXT_BITMAP_SETTLE_SECONDS), "settled: back to bitmaps");
        RetainedText restarted;
        restarted.autoKind = true;
        restarted.sdf = true;
        CHECK(!retainedTextAutoKindStale(restarted, 1.0f, 5.0f), "the wait starts");
        CHECK(!retainedTextAutoKindStale(restarted, 1.0f, 0.1f), "a clock that went back starts it again");
        CHECK(retainedTextAutoKindStale(restarted, 1.0f, 0.1f + RETAINED_TEXT_BITMAP_SETTLE_SECONDS), "and it settles from there");
        // The project's own wait: 0 is at once, a longer one holds SDF longer.
        RetainedText now;
        now.autoKind = true;
        now.sdf = true;
        CHECK(retainedTextAutoKindStale(now, 1.0f, 0.0f, 0.0f), "a wait of 0 goes back to bitmaps at once");
        RetainedText held;
        held.autoKind = true;
        held.sdf = true;
        CHECK(!retainedTextAutoKindStale(held, 1.0f, 0.0f, 1.5f), "a longer wait starts");
        CHECK(!retainedTextAutoKindStale(held, 1.0f, 1.4f, 1.5f), "and holds past the default");
        CHECK(retainedTextAutoKindStale(held, 1.0f, 1.5f, 1.5f), "until its own end");
    }
    CHECK(cases >= 100, "the cases file has its cases");
    CHECK(none > 0 && all > 0 && subset > 0, "the cases cover nothing, all and some");
    std::printf("%d cases: %d none, %d all, %d some quads kept\n", cases, none, all, subset);
    std::printf(g_failures ? "\n%d check(s) failed\n" : "\nall checks passed\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
