// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    ShaderParser.cpp
 * @brief   Parses the `.esshader` format and assembles its stages for GLSL and WGSL.
 */

#include "WaterSunShader.hpp"
#include "ShaderParser.hpp"

#include <functional>
#include "ShaderCanonicalStages.hpp"
#include "ShaderHeaders.hpp"
#include "../core/Log.hpp"
#include "../renderer/frame/SceneDepthWGSL.hpp"
#include "../renderer/store/InstanceConstants.hpp"
#include "../renderer/store/EngineTextureUnits.hpp"
#include "../renderer/store/MaterialConstants.hpp"
#include "../renderer/rhi/GfxEnums.hpp"
#include "../renderer/rhi/WgslBindings.hpp"

#include <string_view>
#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <unordered_set>

#include <utility>
#include <vector>
#include <string>

namespace esengine::resource {

// The WGSL header names the 2D light's binding as a number in its text (u_radiance2D, below): it is this unit's.
static_assert(textureBindingForUnit(RADIANCE_2D_TEXTURE_UNIT) == 32, "u_radiance2D's WGSL binding moved with its unit");
// And the frame's screen layers' (t17, kLitHeaderWGSL).
static_assert(textureBindingForUnit(FRAME_SCREEN_TEXTURE_UNIT) == 34, "u_frameScreen's WGSL binding moved with its unit");

// =============================================================================
// Include Expansion
// =============================================================================

namespace {

// The pieces of a stream this file used, without the stream: libc++'s iostream pulls its locale machinery into the module for the sake of
// splitting lines and appending text, and these do both.

/// getline(stream, line) over a string: lines split at '\n', no empty line after a final one, an empty source yields none.
class LineReader {
public:
    explicit LineReader(const std::string& text) : text_(text) {}
    bool next(std::string& line) {
        if (pos_ >= text_.size()) return false;
        const usize end = text_.find('\n', pos_);
        if (end == std::string::npos) {
            line.assign(text_, pos_, std::string::npos);
            pos_ = text_.size();
        } else {
            line.assign(text_, pos_, end - pos_);
            pos_ = end + 1;
        }
        return true;
    }

private:
    const std::string& text_;
    usize pos_ = 0;
};

/// `stream >> token`: the next run of non-space characters, empty when there are none left.
std::string nextToken(const std::string& text, usize& pos) {
    while (pos < text.size() && std::isspace(static_cast<unsigned char>(text[pos]))) ++pos;
    const usize start = pos;
    while (pos < text.size() && !std::isspace(static_cast<unsigned char>(text[pos]))) ++pos;
    return text.substr(start, pos - start);
}

/// An ostringstream that only appends.
class TextBuilder {
public:
    TextBuilder& operator<<(const std::string& s) { text_ += s; return *this; }
    TextBuilder& operator<<(std::string_view s) { text_ += s; return *this; }
    TextBuilder& operator<<(const char* s) { text_ += s; return *this; }
    TextBuilder& operator<<(char c) { text_ += c; return *this; }
    const std::string& str() const { return text_; }
    void str(const char*) { text_.clear(); }
    void clear() {}

private:
    std::string text_;
};

constexpr u32 kMaxIncludeDepth = 16;

std::string ltrim(const std::string& s) {
    usize start = s.find_first_not_of(" \t");
    return start == std::string::npos ? std::string() : s.substr(start);
}

bool expandIncludes(const std::string& source,
                    const std::string& currentFile,
                    const ShaderIncludeResolver& resolver,
                    std::unordered_set<std::string>& active,
                    u32 depth,
                    std::string& out,
                    std::vector<SourceLine>& outMap,
                    std::string& errorMessage) {
    if (depth > kMaxIncludeDepth) {
        errorMessage = "Shader include depth exceeded " + std::to_string(kMaxIncludeDepth);
        return false;
    }

    LineReader stream(source);
    std::string line;
    u32 lineNumber = 0;
    while (stream.next(line)) {
        ++lineNumber;
        const std::string lead = ltrim(line);
        if (lead.rfind("#include", 0) != 0) {
            out += line;
            out += '\n';
            outMap.push_back(SourceLine{currentFile, lineNumber});
            continue;
        }

        const usize q1 = lead.find('"');
        const usize q2 = (q1 == std::string::npos) ? std::string::npos : lead.find('"', q1 + 1);
        if (q1 == std::string::npos || q2 == std::string::npos || q2 <= q1 + 1) {
            errorMessage = "Malformed #include directive: " + line;
            return false;
        }
        const std::string path = lead.substr(q1 + 1, q2 - q1 - 1);

        if (!resolver) {
            errorMessage = "#include \"" + path + "\" used but no include resolver was provided";
            return false;
        }
        if (active.count(path) != 0) {
            errorMessage = "Circular #include of \"" + path + "\"";
            return false;
        }
        std::optional<std::string> contents = resolver(path);
        if (!contents) {
            errorMessage = "Could not resolve #include \"" + path + "\"";
            return false;
        }

        active.insert(path);
        if (!expandIncludes(*contents, path, resolver, active, depth + 1, out, outMap, errorMessage)) {
            return false;
        }
        active.erase(path);
    }
    return true;
}

/**
 * A domain a shader was authored against, under the name the engine uses now.
 * A `.esshader` has no format version to migrate by, so the spelling from before
 * the lit domains were renamed is answered here: one door, and nothing
 * downstream sees two names.
 */
std::string normalizeDomain(const std::string& authored) {
    if (authored == "Lit2D") return "Lit";
    if (authored == "Unlit2D") return "Unlit";
    return authored;
}

}  // namespace

// =============================================================================
// Parser State
// =============================================================================

enum class ParseState {
    Global,
    Properties,
    Vertex,
    Fragment,
    Variant,
    VertexHook
};

namespace {

bool identChar(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }

std::string declaredName(std::string_view decl) {
    const size_t bracket = decl.find('[');
    if (bracket != std::string_view::npos) decl = decl.substr(0, bracket);
    while (!decl.empty() && !identChar(decl.back())) decl.remove_suffix(1);
    size_t start = decl.size();
    while (start > 0 && identChar(decl[start - 1])) --start;
    return std::string(decl.substr(start));
}

void collectUniformNames(const std::string& glsl, std::unordered_map<std::string, std::string>& out) {
    size_t at = 0;
    while ((at = glsl.find("uniform ", at)) != std::string::npos) {
        if (at > 0 && identChar(glsl[at - 1])) { at += 8; continue; }
        const size_t end = glsl.find_first_of("{;", at);
        if (end == std::string::npos) break;
        if (glsl[end] == ';') {
            const std::string name = declaredName(std::string_view(glsl).substr(at, end - at));
            if (!name.empty()) out.emplace(name, "a uniform");
            at = end + 1;
            continue;
        }
        const std::string block = declaredName(std::string_view(glsl).substr(at, end - at));
        const size_t close = glsl.find('}', end);
        if (close == std::string::npos) break;
        size_t member = end + 1;
        while (member < close) {
            const size_t semi = glsl.find(';', member);
            if (semi == std::string::npos || semi > close) break;
            std::string_view line = std::string_view(glsl).substr(member, semi - member);
            const size_t hash = line.rfind('\n');
            if (hash != std::string_view::npos) line = line.substr(hash + 1);
            const std::string name = declaredName(line);
            if (!name.empty() && line.find('#') == std::string_view::npos) out.emplace(name, block);
            member = semi + 1;
        }
        at = close + 1;
    }
}

const std::unordered_map<std::string, std::string>& engineUniformNames(const ParsedShader& parsed) {
    static std::mutex lock;
    static std::unordered_map<std::string, std::unordered_map<std::string, std::string>> byDomain;
    std::lock_guard<std::mutex> guard(lock);
    const std::string key = parsed.domain + (parsed.vertexIsCanonical ? "|canonical" : "|own");
    auto found = byDomain.find(key);
    if (found != byDomain.end()) return found->second;

    ParsedShader probe;
    probe.valid = true;
    probe.version = parsed.version;
    probe.domain = parsed.domain;
    probe.vertexIsCanonical = parsed.vertexIsCanonical;
    probe.stages[ShaderStage::Vertex] = parsed.vertexIsCanonical ? parsed.stages.at(ShaderStage::Vertex) : "void main() {}\n";
    probe.stages[ShaderStage::Fragment] = "void main() {}\n";
    const std::vector<std::string> everything{
        "MESH", "MESH_NORMALS", "MESH_TANGENTS", "MESH_LIGHTMAP", "SKINNED", "ES_RECEIVE_SHADOW",
        "ES_ENV_MAP", "ES_SURFACE_3D", "ES_GBUFFER", "ES_VELOCITY", "ES_OPAQUE"};
    auto& names = byDomain[key];
    for (const ShaderStage stage : {ShaderStage::Vertex, ShaderStage::Fragment}) {
        collectUniformNames(ShaderParser::assembleStage(probe, stage, "", everything, ShaderTargetLanguage::GLSL_ES300), names);
    }
    return names;
}

}  // namespace

// =============================================================================
// Public Methods
// =============================================================================

ParsedShader ShaderParser::parse(const std::string& source) {
    return parse(source, ShaderIncludeResolver{});
}

ParsedShader ShaderParser::parse(const std::string& source, const ShaderIncludeResolver& resolver) {
    ParsedShader result;
    result.valid = false;

    if (source.empty()) {
        result.errorMessage = "Empty shader source";
        return result;
    }

    std::string expanded;
    {
        std::unordered_set<std::string> active;
        std::string includeError;
        if (!expandIncludes(source, std::string{}, resolver, active, 0,
                            expanded, result.expandedLineMap, includeError)) {
            result.errorMessage = includeError;
            return result;
        }
    }

    LineReader stream(expanded);
    std::string line;
    ParseState state = ParseState::Global;
    std::string currentVariantName;
    TextBuilder currentSection;
    std::vector<SourceLine> currentSectionMap;
    bool currentSectionIsWGSL = false;
    bool currentSectionIsFullWGSL = false;
    u32 lineNumber = 0;

    while (stream.next(line)) {
        lineNumber++;
        std::string directive, argument;
        parseDirective(line, directive, argument);

        if (directive == "shader") {
            if (argument.size() >= 2 && argument.front() == '"' && argument.back() == '"') {
                result.name = argument.substr(1, argument.size() - 2);
            } else {
                result.name = argument;
            }
            continue;
        }

        if (directive == "version") {
            result.version = argument;
            continue;
        }

        if (directive == "feature") {
            // Declares a compile-time variant keyword. Self-documenting; the consumer
            // chooses which features to enable and assembleStage injects their #defines.
            if (!argument.empty()) result.features.push_back(argument);
            continue;
        }

        if (directive == "param") {
            // Declarative material parameter: ShaderParser owns its std140 slot in the
            // generated MaterialConstants block (or a sampler unit for textures).
            ShaderProperty prop = parseParamDirective(argument);
            if (!prop.name.empty()) result.properties.push_back(prop);
            continue;
        }

        if (directive == "coverage") {
            result.coverageParam = argument;
            continue;
        }

        if (directive == "tips") {
            result.tipParam = argument;
            continue;
        }

        if (directive == "scenedepth") {
            result.sceneDepthParam = trim(argument);
            continue;
        }

        if (directive == "outline") {
            result.outlineParam = trim(argument);
            continue;
        }

        if (directive == "hairshadow") {
            result.hairShadowParam = argument;
            continue;
        }

        if (directive == "gbuffer") {
            result.usesGBuffer = true;
            continue;
        }

        if (directive == "lights") {
            result.usesLights = true;
            continue;
        }

        if (directive == "highprecision") {
            result.highPrecision = true;
            continue;
        }

        if (directive == "lightonly") {
            result.lightOnly = true;
            continue;
        }

        if (directive == "depthinput") {
            const auto name = trim(argument);
            if (!name.empty()) result.depthInputs.push_back(name);
            continue;
        }

        if (directive == "vertexbounds") {
            // How far the vertex hook may move a vertex, in the mesh's local units.
            result.vertexBounds = std::strtof(argument.c_str(), nullptr);
            if (!(result.vertexBounds >= 0.0f)) result.vertexBounds = 0.0f;
            continue;
        }

        if (directive == "vertexoffset") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma vertexoffset at line " + std::to_string(lineNumber);
                return result;
            }
            if (!argument.empty() && argument != "wgsl") {
                result.errorMessage = "Unknown vertexoffset language '" + argument + "' at line " +
                                      std::to_string(lineNumber) + " (expected no tag for GLSL, or 'wgsl')";
                return result;
            }
            state = ParseState::VertexHook;
            currentSectionIsWGSL = !argument.empty();
            currentSectionIsFullWGSL = false;
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "domain") {
            if (!argument.empty()) result.domain = normalizeDomain(argument);
            continue;
        }

        if (directive == "lighting") {
            // `#pragma lighting direct`: this surface is lit by the lights of the block and hard shadows only (see ES_LIGHT_DIRECT).
            if (trim(argument) == "direct") result.lightingDirect = true;
            // `#pragma lighting response`: the shader answers what each light does to it (see ES_LIGHT_RESPONSE).
            if (trim(argument) == "response") result.lightingResponse = true;
            continue;
        }

        if (directive == "switch") {
            // Material-controlled compile-time toggle: `#pragma switch NAME [default(on|off)]`.
            usize swPos = 0;
            ShaderSwitch decl;
            decl.name = nextToken(argument, swPos);
            if (!decl.name.empty()) {
                const usize p = argument.find("default(");
                if (p != std::string::npos) {
                    const usize open = p + 8;
                    const usize close = argument.find(')', open);
                    if (close != std::string::npos) {
                        const std::string v = trim(argument.substr(open, close - open));
                        decl.defaultOn = (v == "on" || v == "true" || v == "1");
                    }
                }
                result.switches.push_back(decl);
            }
            continue;
        }

        if (directive == "properties") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma properties at line " + std::to_string(lineNumber);
                return result;
            }
            state = ParseState::Properties;
            continue;
        }

        if (directive == "vertex" || directive == "fragment") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma " + directive +
                                      " at line " + std::to_string(lineNumber);
                return result;
            }
            // `#pragma fragment wgsl` opens the WGSL twin; `wgsl full` is self-contained and takes no injected headers.
            if (!argument.empty() && argument != "wgsl" && argument != "wgsl full") {
                result.errorMessage = "Unknown stage language '" + argument +
                                      "' at line " + std::to_string(lineNumber) +
                                      " (expected no tag for GLSL, 'wgsl', or 'wgsl full')";
                return result;
            }
            state = (directive == "vertex") ? ParseState::Vertex : ParseState::Fragment;
            currentSectionIsWGSL = !argument.empty();
            currentSectionIsFullWGSL = (argument == "wgsl full");
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "variant") {
            if (state != ParseState::Global) {
                result.errorMessage = "Unexpected #pragma variant at line " + std::to_string(lineNumber);
                return result;
            }
            state = ParseState::Variant;
            currentVariantName = argument;
            currentSection.str("");
            currentSection.clear();
            currentSectionMap.clear();
            continue;
        }

        if (directive == "end") {
            switch (state) {
                case ParseState::Properties:
                    break;
                case ParseState::Vertex:
                case ParseState::Fragment: {
                    const ShaderStage s = (state == ParseState::Vertex) ? ShaderStage::Vertex
                                                                        : ShaderStage::Fragment;
                    auto& stages = currentSectionIsWGSL ? result.wgslStages : result.stages;
                    auto& maps = currentSectionIsWGSL ? result.wgslStageLineMaps : result.stageLineMaps;
                    stages[s] = currentSection.str();
                    maps[s] = std::move(currentSectionMap);
                    if (currentSectionIsWGSL && currentSectionIsFullWGSL) {
                        result.wgslStageFull[s] = true;
                    }
                    currentSectionMap.clear();
                    currentSectionIsWGSL = false;
                    currentSectionIsFullWGSL = false;
                    break;
                }
                case ParseState::VertexHook:
                    (currentSectionIsWGSL ? result.wgslVertexHook : result.vertexHook) = currentSection.str();
                    currentSectionMap.clear();
                    currentSectionIsWGSL = false;
                    break;
                case ParseState::Variant:
                    result.variants[currentVariantName] = currentSection.str();
                    currentVariantName.clear();
                    currentSectionMap.clear();
                    break;
                default:
                    break;
            }
            state = ParseState::Global;
            continue;
        }

        switch (state) {
            case ParseState::Global:
                if (!trim(line).empty() && line[0] != '/' && trim(line).substr(0, 2) != "//") {
                    result.sharedCode += line + "\n";
                }
                break;

            case ParseState::Properties: {
                std::string trimmedLine = trim(line);
                if (!trimmedLine.empty() && trimmedLine.find("uniform") != std::string::npos) {
                    ShaderProperty prop = parsePropertyAnnotation(line);
                    if (!prop.name.empty()) {
                        result.properties.push_back(prop);
                    }
                }
                break;
            }

            case ParseState::Vertex:
            case ParseState::Fragment:
            case ParseState::VertexHook:
            case ParseState::Variant: {
                currentSection << line << "\n";
                const SourceLine src = (lineNumber >= 1 && lineNumber <= result.expandedLineMap.size())
                    ? result.expandedLineMap[lineNumber - 1]
                    : SourceLine{};
                currentSectionMap.push_back(src);
                break;
            }
        }
    }

    if (state != ParseState::Global) {
        result.errorMessage = "Unexpected end of file - missing #pragma end";
        return result;
    }

    if (result.stages.find(ShaderStage::Vertex) == result.stages.end()) {
        // Fragment-only authoring: 2D domains get the canonical batch-space
        // pass-through, PostProcess the canonical fullscreen pass-through.
        if (result.domain == "Unlit" || result.domain == "Lit") {
            result.stages[ShaderStage::Vertex] = canonicalVertexStage(result.domain == "Lit", result.vertexHook, result.outlineParam);
            result.vertexIsCanonical = true;
        } else if (result.domain == "PostProcess") {
            result.stages[ShaderStage::Vertex] = canonicalPPVertexStage();
        } else {
            result.errorMessage = "Missing vertex shader stage";
            return result;
        }
    }

    if (result.stages.find(ShaderStage::Fragment) == result.stages.end()) {
        result.errorMessage = "Missing fragment shader stage";
        return result;
    }

    // Same for the WGSL twin: a fragment-only twin gets the domain's canonical
    // WGSL vertex, and the flag makes the fragment assembly inject the matching
    // VSOut interface. A file with no wgsl sections simply has no twin.
    if (result.wgslStages.count(ShaderStage::Fragment) != 0 &&
        result.wgslStages.count(ShaderStage::Vertex) == 0) {
        if (result.domain == "Unlit" || result.domain == "Lit") {
            result.wgslStages[ShaderStage::Vertex] = canonicalVertexStageWGSL(result.domain == "Lit", result.wgslVertexHook, result.outlineParam);
            result.wgslVertexIsCanonical = true;
        } else if (result.domain == "PostProcess") {
            result.wgslStages[ShaderStage::Vertex] = canonicalPPVertexStageWGSL();
            result.wgslVertexIsCanonical = true;
        }
    }

    if (!result.properties.empty()) {
        const auto& engine = engineUniformNames(result);
        for (const auto& prop : result.properties) {
            const auto clash = engine.find(prop.name);
            if (clash == engine.end()) continue;
            result.errorMessage = "#pragma param '" + prop.name + "' is reserved: the engine declares it in " +
                (clash->second == "a uniform" ? std::string("a uniform") : "the " + clash->second + " block") +
                " of every " + result.domain + " shader, and on WebGL two declarations of one name do not compile. " +
                (clash->second == "TimeConstants"
                    ? "Read it directly instead (GLSL: u_time.x = seconds, u_time.y = frame delta, u_viewport.xy = canvas pixels; "
                      "WGSL: tc.u_time / tc.u_viewport). "
                    : "") +
                "Give a parameter of your own a different name.";
            return result;
        }
    }

    computeMaterialLayout(result);

    result.valid = true;
    return result;
}

std::string ShaderParser::assembleStage(const ParsedShader& parsed,
                                        ShaderStage stage,
                                        const std::string& platform,
                                        const std::vector<std::string>& features,
                                        ShaderTargetLanguage target) {
    return assembleStageEx(parsed, stage, platform, features, target).source;
}

std::string ShaderParser::variantKey(const std::vector<std::string>& features) {
    std::vector<std::string> sorted(features);
    std::sort(sorted.begin(), sorted.end());
    std::string key;
    for (const auto& f : sorted) {
        if (!key.empty()) key += '|';
        key += f;
    }
    return key;
}

namespace {

bool isIdent(char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; }

/// The name of a GLSL fragment stage's colour output: the `out vec4` at location 0, else the first `out vec4` with no location.
/// Only statement-level declarations count, not a function's `out` parameters.
std::string glslColourOutput(const std::string& src) {
    std::string unplaced;
    usize start = 0;
    while (start < src.size()) {
        usize end = src.find('\n', start);
        if (end == std::string::npos) end = src.size();
        std::string line = src.substr(start, end - start);
        start = end + 1;
        const usize first = line.find_first_not_of(" \t");
        if (first == std::string::npos) continue;
        line = line.substr(first);
        const bool placed = line.rfind("layout", 0) == 0;
        const usize outAt = placed ? line.find(") out ") : 0;
        if (!(placed ? outAt != std::string::npos : line.rfind("out ", 0) == 0)) continue;
        const usize semi = line.find(';');
        if (semi == std::string::npos || line.find('(', placed ? outAt : 0) < semi && !placed) continue;
        const std::string decl = line.substr(placed ? outAt + 2 : 0, semi - (placed ? outAt + 2 : 0));
        if (decl.find("vec4") == std::string::npos) continue;
        usize nameEnd = decl.find_last_not_of(" \t");
        if (nameEnd == std::string::npos) continue;
        usize nameStart = nameEnd;
        while (nameStart > 0 && isIdent(decl[nameStart - 1])) --nameStart;
        const std::string name = decl.substr(nameStart, nameEnd - nameStart + 1);
        if (placed) {
            const usize loc = line.find("location");
            const usize eq = loc == std::string::npos ? std::string::npos : line.find('=', loc);
            if (eq != std::string::npos && std::atoi(line.c_str() + eq + 1) == 0) return name;
        } else if (unplaced.empty()) {
            unplaced = name;
        }
    }
    return unplaced;
}

/// Where `name(` is called as a whole word.
usize findWord(const std::string& text, const std::string& word, usize from = 0) {
    for (usize at = text.find(word, from); at != std::string::npos; at = text.find(word, at + 1)) {
        const bool before = at > 0 && isIdent(text[at - 1]);
        const usize end = at + word.size();
        const bool after = end < text.size() && isIdent(text[end]);
        if (!before && !after) return at;
    }
    return std::string::npos;
}

std::string trimmed(std::string s) {
    const usize a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return "";
    const usize b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

/// @p text without its WGSL attributes (`@location(0)`, `@builtin(position)`, `@interpolate(flat)`): what a function that is
/// not an entry point may not carry on its parameters or its return type.
std::string withoutAttributes(const std::string& text) {
    std::string out;
    for (usize i = 0; i < text.size();) {
        if (text[i] != '@') { out += text[i++]; continue; }
        ++i;
        while (i < text.size() && isIdent(text[i])) ++i;
        usize j = i;
        while (j < text.size() && (text[j] == ' ' || text[j] == '\t')) ++j;
        if (j < text.size() && text[j] == '(') {
            usize depth = 0;
            for (; j < text.size(); ++j) {
                if (text[j] == '(') ++depth;
                else if (text[j] == ')' && --depth == 0) { ++j; break; }
            }
            i = j;
        }
    }
    return out;
}

}  // namespace

std::string ShaderParser::premultiplyOutput(const std::string& fragment, ShaderTargetLanguage target) {
    return wrapFragmentOutput(fragment, target, /*premultiply=*/true, /*softClip=*/false);
}

namespace {

/// What a wrapped entry reads to fade under a soft UI mask: the ClipConstants block (binding 6, the draw list's per-draw clip) and the
/// fade at a framebuffer position, as the batch shader has them. A zero block, the draw's when no soft mask holds it, fades nothing.
const char* kSoftClipGlsl =
    "layout(std140) uniform ClipConstants {\n"
    "    highp vec4 u_clipRect;\n"
    "    highp vec4 u_clipEdge;\n"
    "};\n"
    "float es_softClip(highp vec2 p) {\n"
    "    if (u_clipEdge.x + u_clipEdge.y + u_clipEdge.z + u_clipEdge.w <= 0.0) return 1.0;\n"
    "    highp vec4 inside = vec4(p - u_clipRect.xy, u_clipRect.zw - p);\n"
    "    highp vec4 fade = clamp(inside / max(u_clipEdge, vec4(1e-4)), 0.0, 1.0);\n"
    "    fade = mix(vec4(1.0), fade, step(vec4(1e-4), u_clipEdge));\n"
    "    return fade.x * fade.y * fade.z * fade.w;\n"
    "}\n";
const char* kSoftClipWgsl =
    "struct ClipConstants { u_clipRect : vec4f, u_clipEdge : vec4f };\n"
    "@group(0) @binding(6) var<uniform> es_clip : ClipConstants;\n"
    "fn es_softClip(p : vec2f) -> f32 {\n"
    "    let edge = es_clip.u_clipEdge;\n"
    "    if (edge.x + edge.y + edge.z + edge.w <= 0.0) { return 1.0; }\n"
    "    let inside = vec4f(p - es_clip.u_clipRect.xy, es_clip.u_clipRect.zw - p);\n"
    "    let fade = mix(vec4f(1.0), clamp(inside / max(edge, vec4f(1e-4)), vec4f(0.0), vec4f(1.0)), step(vec4f(1e-4), edge));\n"
    "    return fade.x * fade.y * fade.z * fade.w;\n"
    "}\n";

/// The field of struct @p type that carries `@builtin(position)`, or "" when it has none.
std::string positionFieldOf(const std::string& fragment, const std::string& type) {
    for (usize at = findWord(fragment, "struct"); at != std::string::npos; at = findWord(fragment, "struct", at + 6)) {
        const usize open = fragment.find('{', at);
        if (open == std::string::npos) return "";
        if (trimmed(fragment.substr(at + 6, open - at - 6)) != type) continue;
        const usize close = fragment.find('}', open);
        const usize pos = fragment.find("@builtin(position)", open);
        if (pos == std::string::npos || pos > close) return "";
        const usize colon = fragment.find(':', pos);
        return trimmed(withoutAttributes(fragment.substr(pos, colon - pos)));
    }
    return "";
}

/**
 * @p wgsl with its fragment entry setting `es_fragCoord` (kLitHeaderWGSL) to the pixel it shades, first thing. The position is
 * the entry's own `@builtin(position)`, a parameter or a field of a parameter's struct (the engine's VSOut has `pos`); an entry
 * with neither is given the parameter. The entry keeps its name and its arguments, so a wrapper made later (wrapFragmentOutput)
 * still finds the position where it looks. Unchanged when there is no entry to read.
 */
std::string exposeFragCoordWGSL(const std::string& wgsl) {
    const usize attr = wgsl.find("@fragment");
    if (attr == std::string::npos) return wgsl;
    const usize fn = findWord(wgsl, "fn", attr);
    const usize open = fn == std::string::npos ? std::string::npos : wgsl.find('(', fn);
    if (open == std::string::npos) return wgsl;
    usize close = open, depth = 0;
    for (; close < wgsl.size(); ++close) {
        if (wgsl[close] == '(') ++depth;
        else if (wgsl[close] == ')' && --depth == 0) break;
    }
    if (close >= wgsl.size()) return wgsl;
    const std::string params = wgsl.substr(open + 1, close - open - 1);
    std::string position;
    usize level = 0, from = 0;
    for (usize i = 0; i <= params.size() && position.empty(); ++i) {
        const char c = i < params.size() ? params[i] : ',';
        if (c == '(' || c == '<') ++level;
        else if (c == ')' || c == '>') --level;
        else if (c == ',' && level == 0) {
            const std::string p = params.substr(from, i - from);
            from = i + 1;
            const usize colon = p.find(':');
            if (colon == std::string::npos) continue;
            const std::string head = trimmed(p.substr(0, colon));
            usize s = head.size();
            while (s > 0 && isIdent(head[s - 1])) --s;
            if (s >= head.size()) continue;
            const std::string arg = head.substr(s);
            if (p.find("@builtin(position)") != std::string::npos) position = arg;
            else if (const std::string field = positionFieldOf(wgsl, trimmed(p.substr(colon + 1))); !field.empty()) {
                position = arg + "." + field;
            }
        }
    }
    std::string out = wgsl;
    usize closeAt = close;
    if (position.empty()) {
        const std::string added = trimmed(params).empty() ? "@builtin(position) es_frag_pos : vec4f"
                                                          : ", @builtin(position) es_frag_pos : vec4f";
        out.insert(closeAt, added);
        closeAt += added.size();
        position = "es_frag_pos";
    }
    const usize body = out.find('{', closeAt);
    if (body == std::string::npos) return wgsl;
    out.insert(body + 1, "\n    es_fragCoord = " + position + ".xy;");
    return out;
}

}  // namespace

std::string ShaderParser::mirrorFragmentColor(const std::string& fragment) {
    const std::string output = glslColourOutput(fragment);
    if (output.empty() || !std::all_of(output.begin(), output.end(), isIdent) ||
        findWord(fragment, "es_checkpoint_color") != std::string::npos ||
        findWord(fragment, "es_checkpoint_main") != std::string::npos) return {};

    // Rename the outer entry only. Material fog wraps the authored entry in
    // a preprocessor alias. Wrapping that inner entry would copy before fog,
    // output transforms, and coverage wrappers have finalized the colour.
    usize entry = std::string::npos;
    for (usize at = findWord(fragment, "main"); at != std::string::npos; at = findWord(fragment, "main", at + 4)) {
        if (at == 0) continue;
        const usize before = fragment.find_last_not_of(" \t\r\n", at - 1);
        const usize after = fragment.find_first_not_of(" \t\r\n", at + 4);
        if (before != std::string::npos && before >= 3 && fragment.compare(before - 3, 4, "void") == 0 &&
            after != std::string::npos && fragment[after] == '(') entry = at;
    }
    if (entry == std::string::npos) return {};

    std::string source = fragment;
    source.replace(entry, 4, "es_checkpoint_main");
    // WebGL2 requires explicit locations when several outputs are present.
    // The unqualified colour also appears in the non-GBuffer branch.
    for (usize start = 0; start < source.size();) {
        usize end = source.find('\n', start);
        if (end == std::string::npos) end = source.size();
        const usize first = source.find_first_not_of(" \t", start);
        if (first < end && source.compare(first, 4, "out ") == 0) {
            const usize semi = source.find(';', first);
            if (semi < end && trimmed(source.substr(first + 4, semi - first - 4)).ends_with(" " + output)) {
                constexpr std::string_view layout = "layout(location=0) ";
                source.insert(first, layout);
                end += layout.size();
            }
        }
        start = end + 1;
    }
    source += "\nlayout(location=3) out highp vec4 es_checkpoint_color;\n"
              "void main() { es_checkpoint_main(); es_checkpoint_color = " + output + "; }\n";
    return source;
}

namespace {

/// What a wrapper does to the colour before anything else: given its name and that of the entry's VSOut parameter.
using WgslColourStep = std::function<std::string(const std::string& colour, const std::string& varyings)>;

/// @p fragment with its entry wrapped: the author's, renamed @p author, then @p first and the output transforms on its colour. "" where
/// there is no entry or colour output to wrap.
std::string wrapFragmentWGSL(const std::string& fragment, const char* author, bool premultiply, bool softClip, u32 coverageSamples,
                             const WgslColourStep& first) {
    // WGSL: `@fragment fn NAME(PARAMS) -> RET {`.
    const usize attr = fragment.find("@fragment");
    if (attr == std::string::npos) return "";
    const usize fn = findWord(fragment, "fn", attr);
    const usize open = fn == std::string::npos ? std::string::npos : fragment.find('(', fn);
    if (open == std::string::npos) return "";
    usize close = open, depth = 0;
    for (; close < fragment.size(); ++close) {
        if (fragment[close] == '(') ++depth;
        else if (fragment[close] == ')' && --depth == 0) break;
    }
    const usize arrow = fragment.find("->", close);
    const usize body = fragment.find('{', close);
    if (close >= fragment.size() || arrow == std::string::npos || body == std::string::npos || arrow > body) return "";
    const std::string name = trimmed(fragment.substr(fn + 2, open - fn - 2));
    const std::string params = fragment.substr(open + 1, close - open - 1);
    const std::string ret = trimmed(fragment.substr(arrow + 2, body - arrow - 2));
    // The arguments, by name: each parameter is `[@attrs] name : type`, split at the top level. And where the fragment's position
    // is: a parameter that is it, or the field of a parameter's struct that carries it (the engine's VSOut has `pos`).
    std::vector<std::string> args;
    std::string position, varyings;
    {
        usize level = 0, from = 0;
        for (usize i = 0; i <= params.size(); ++i) {
            const char c = i < params.size() ? params[i] : ',';
            if (c == '(' || c == '<') ++level;
            else if (c == ')' || c == '>') --level;
            else if (c == ',' && level == 0) {
                const std::string p = params.substr(from, i - from);
                from = i + 1;
                const usize colon = p.find(':');
                if (colon == std::string::npos) continue;
                std::string head = trimmed(p.substr(0, colon));
                usize s = head.size();
                while (s > 0 && isIdent(head[s - 1])) --s;
                if (s >= head.size()) continue;
                const std::string arg = head.substr(s);
                args.push_back(arg);
                if (trimmed(p.substr(colon + 1)) == "VSOut") varyings = arg;
                if (!position.empty()) continue;
                if (p.find("@builtin(position)") != std::string::npos) {
                    position = arg;
                } else if (const std::string field = positionFieldOf(fragment, trimmed(p.substr(colon + 1))); !field.empty()) {
                    position = arg + "." + field;
                }
            }
        }
    }
    std::string call = std::string(author) + "(";
    for (usize i = 0; i < args.size(); ++i) call += (i ? ", " : "") + args[i];
    call += ")";
    std::string wrapperParams = params;
    if ((softClip || coverageSamples != 0) && position.empty()) {
        // No parameter of the author's carries the position: the wrapper takes it for itself.
        wrapperParams = trimmed(params).empty() ? "@builtin(position) es_frag_pos : vec4f"
                                                : params + ", @builtin(position) es_frag_pos : vec4f";
        position = "es_frag_pos";
    }
    // What a colour becomes: premultiplied, then faded (the whole of a premultiplied one, the coverage of a straight one).
    const auto finish = [&](const std::string& c) {
        std::string lines = first ? first(c, varyings) : std::string{};
        if (premultiply) lines += "    " + c + " = vec4f(" + c + ".rgb * " + c + ".a, " + c + ".a);\n";
        if (softClip) {
            lines += premultiply ? "    " + c + " = " + c + " * es_softClip(" + position + ".xy);\n"
                                 : "    " + c + " = vec4f(" + c + ".rgb, " + c + ".a * es_softClip(" + position + ".xy));\n";
        }
        return lines;
    };
    // What it returns: a colour at location 0, or a struct with one there.
    std::string returnType = ret;
    if (const usize space = ret.rfind(' '); space != std::string::npos && ret[0] == '@') returnType = trimmed(ret.substr(space));
    const auto maskCode = [&](const std::string& colour) {
        if (coverageSamples == 0) return std::string{};
        return "    let samples = " + std::to_string(coverageSamples) + "u;\n"
            "    let count = u32(clamp(" + colour + ".a, 0.0, 1.0) * f32(samples) + 0.5);\n"
            "    let valid = 0xffffffffu >> (32u - samples);\n"
            "    var mask = valid;\n"
            "    if (count < samples) {\n"
            "        let bits = (1u << count) - 1u;\n"
            "        let rotation = (u32(" + position + ".x) + 2u * u32(" + position + ".y)) % samples;\n"
            "        mask = bits;\n"
            "        if (rotation != 0u) { mask = ((bits << rotation) | (bits >> (samples - rotation))) & valid; }\n"
            "    }\n"
            "    " + colour + " = vec4f(" + colour + ".rgb, 1.0);\n";
    };
    std::string tail;
    std::string resultDecl;
    if (returnType == "vec4f" || returnType == "vec4<f32>") {
        tail = "    var c = " + call + ";\n" + finish("c");
        if (coverageSamples != 0) {
            resultDecl = "@location(0) color : vec4f,";
            tail += maskCode("c") + "    return EsCoverageOutput(c, mask);\n";
        } else tail += "    return c;\n";
    } else {
        const usize decl = fragment.find("struct " + returnType);
        const usize open2 = decl == std::string::npos ? std::string::npos : fragment.find('{', decl);
        const usize close2 = open2 == std::string::npos ? std::string::npos : fragment.find('}', open2);
        const usize loc = open2 == std::string::npos ? std::string::npos : fragment.find("@location(0)", open2);
        if (loc == std::string::npos || loc > close2) return "";
        const usize colon = fragment.find(':', loc);
        const std::string field = trimmed(fragment.substr(loc + 12, colon - loc - 12));
        if (field.empty()) return "";
        tail = "    var o = " + call + ";\n" + finish("o." + field);
        if (coverageSamples != 0) {
            resultDecl = trimmed(fragment.substr(open2 + 1, close2 - open2 - 1));
            if (resultDecl.find("@builtin(sample_mask)") != std::string::npos) return "";
            if (resultDecl.back() != ',') resultDecl += ',';
            tail += maskCode("o." + field) + "    return EsCoverageOutput(";
            for (const auto& member : ShaderParser::splitFeatures(withoutAttributes(resultDecl))) {
                const auto end = member.find(':');
                if (end == std::string::npos) return "";
                tail += "o." + trimmed(member.substr(0, end)) + ", ";
            }
            tail += "mask);\n";
        } else tail += "    return o;\n";
    }
    std::string src = fragment;
    // The author's entry, renamed and no longer the stage's: an ordinary function, so its parameters and its result lose the
    // stage attributes only an entry point may carry.
    src.replace(attr, body - attr, "fn " + std::string(author) + "(" + withoutAttributes(params) + ") -> " +
                                       trimmed(withoutAttributes(ret)) + " ");
    if (softClip) src += std::string("\n") + kSoftClipWgsl;
    if (!resultDecl.empty()) src += "\nstruct EsCoverageOutput { " + resultDecl + " @builtin(sample_mask) mask : u32 };\n";
    src += "\n@fragment fn " + name + "(" + wrapperParams + ") -> "
        + (resultDecl.empty() ? ret : "EsCoverageOutput") + " {\n" + tail + "}\n";
    return src;
}

}  // namespace

std::string ShaderParser::wrapFragmentOutput(const std::string& fragment, ShaderTargetLanguage target,
                                             bool premultiply, bool softClip, u32 coverageSamples) {
    static const char* kAuthor = "es_author_fragment";
    if (!premultiply && !softClip && coverageSamples == 0) return fragment;
    // Shift counts must fit one mask word. The WebGPU backend always uses four samples.
    if (coverageSamples > 32 || coverageSamples == 1) return "";
    if (target != ShaderTargetLanguage::WGSL) {
        const std::string out = glslColourOutput(fragment);
        usize fogEntry = fragment.find("#undef main\nuniform highp float u_esFogDepthWriter;");
        if (fogEntry == std::string::npos) fogEntry = fragment.find("#undef main\nuniform highp float u_esHeightFog;");
        usize at = findWord(fragment, "main", fogEntry == std::string::npos ? 0 : fogEntry + sizeof("#undef main"));
        // The definition, not a mention: `void main` followed by its parameter list.
        while (at != std::string::npos) {
            const usize before = fragment.find_last_not_of(" \t\r\n", at == 0 ? 0 : at - 1);
            if (before != std::string::npos && before >= 3 && fragment.compare(before - 3, 4, "void") == 0) break;
            at = findWord(fragment, "main", at + 1);
        }
        if (out.empty() || at == std::string::npos) return "";
        std::string src = fragment;
        std::string coverage;
        if (coverageSamples != 0) {
            if (findWord(fragment, "gl_SampleMask") != std::string::npos) return "";
            coverage = "    gl_SampleMask[0] = -1;\n"
                "    if (gl_NumSamples > 1) {\n"
                "        highp uint samples = uint(gl_NumSamples);\n"
                "        highp uint count = uint(clamp(" + out + ".a, 0.0, 1.0) * float(samples) + 0.5);\n"
                "        if (count < samples) {\n"
                "            highp uint bits = (1u << count) - 1u;\n"
                "            highp uint rotation = (uint(gl_FragCoord.x) + 2u * uint(gl_FragCoord.y)) % samples;\n"
                "            highp uint valid = 0xffffffffu >> (32u - samples);\n"
                "            highp uint rotated = rotation == 0u ? bits : (bits << rotation) | (bits >> (samples - rotation));\n"
                "            gl_SampleMask[0] = int(rotated & valid);\n"
                "        }\n"
                "        " + out + ".a = 1.0;\n"
                "    }\n";
            // Apply fog to the samples that survive, after alpha has become their coverage.
            if (fogEntry != std::string::npos && !premultiply && !softClip) {
                constexpr std::string_view entry = "    es_sceneMaterialFragment();\n";
                const auto body = src.find(entry, at);
                if (body == std::string::npos) return "";
                src.insert(body + entry.size(), coverage);
                src.insert(src.find('\n') + 1, "#extension GL_OES_sample_variables : require\n");
                return src;
            }
        }
        src.replace(at, 4, kAuthor);
        if (coverageSamples != 0) src.insert(src.find('\n') + 1, "#extension GL_OES_sample_variables : require\n");
        if (softClip) src += std::string("\n") + kSoftClipGlsl;
        src += "\nvoid main() {\n    " + std::string(kAuthor) + "();\n";
        if (premultiply) src += "    " + out + ".rgb *= " + out + ".a;\n";
        // Premultiplied, the whole colour fades; straight, its coverage.
        if (softClip) {
            src += premultiply ? "    " + out + " *= es_softClip(gl_FragCoord.xy);\n"
                               : "    " + out + ".a *= es_softClip(gl_FragCoord.xy);\n";
        }
        src += coverage + "}\n";
        return src;
    }
    return wrapFragmentWGSL(fragment, kAuthor, premultiply, softClip, coverageSamples, {});
}

std::vector<std::string> ShaderParser::splitFeatures(const std::string& csv) {
    std::vector<std::string> features;
    for (usize start = 0; start <= csv.size();) {
        const usize comma = csv.find(',', start);
        const usize end = comma == std::string::npos ? csv.size() : comma;
        const std::string f = trim(csv.substr(start, end - start));
        if (!f.empty()) features.push_back(f);
        if (comma == std::string::npos) break;
        start = comma + 1;
    }
    return features;
}

namespace {

usize wordCount(const std::string& text, const std::string& word) {
    usize n = 0;
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + word.size())) {
        const bool before = at > 0 && (std::isalnum(static_cast<unsigned char>(text[at - 1])) || text[at - 1] == '_');
        const usize end = at + word.size();
        const bool after = end < text.size() && (std::isalnum(static_cast<unsigned char>(text[end])) || text[end] == '_');
        if (!before && !after) ++n;
    }
    return n;
}

std::string withoutDefines(std::string text, const std::vector<std::string>& names) {
    for (const auto& name : names) {
        const std::string line = "#define " + name + " 1\n";
        if (const usize at = text.find(line); at != std::string::npos) text.erase(at, line.size());
    }
    return text;
}

}  // namespace

std::vector<std::string> ShaderParser::featuresRead(const ParsedShader& parsed,
                                                    const std::vector<std::string>& features,
                                                    ShaderTargetLanguage target) {
    if (target != ShaderTargetLanguage::GLSL_ES300 || !parsed.valid) return features;
    const std::string vertex = assembleStage(parsed, ShaderStage::Vertex, "", features, target);
    const std::string fragment = assembleStage(parsed, ShaderStage::Fragment, "", features, target);
    std::vector<std::string> kept, dropped;
    for (const auto& f : features) {
        const usize defines = wordCount(vertex, "#define " + f) + wordCount(fragment, "#define " + f);
        (wordCount(vertex, f) + wordCount(fragment, f) > defines ? kept : dropped).push_back(f);
    }
    if (dropped.empty()) return features;
    if (assembleStage(parsed, ShaderStage::Vertex, "", kept, target) != withoutDefines(vertex, dropped)
        || assembleStage(parsed, ShaderStage::Fragment, "", kept, target) != withoutDefines(fragment, dropped)) {
        return features;
    }
    return kept;
}

namespace {

u32 countNewlines(const std::string& s) {
    u32 n = 0;
    for (char c : s) {
        if (c == '\n') ++n;
    }
    return n;
}

const char* glslTypeName(ShaderPropertyType t) {
    switch (t) {
        case ShaderPropertyType::Float: return "float";
        case ShaderPropertyType::Vec2:  return "vec2";
        case ShaderPropertyType::Vec3:  return "vec3";
        case ShaderPropertyType::Vec4:
        case ShaderPropertyType::Color: return "vec4";
        case ShaderPropertyType::Int:   return "int";
        default:                        return "float";
    }
}

// =============================================================================
// WGSL twins of the injected headers. Blocks keep GLSL member names behind short vars (tc., mc., lc.), and
// WGSL uniform layout matches std140 for the param types, so MaterialConstants offsets serve both.
// =============================================================================

const char* wgslTypeName(ShaderPropertyType t) {
    switch (t) {
        case ShaderPropertyType::Float: return "f32";
        case ShaderPropertyType::Vec2:  return "vec2f";
        case ShaderPropertyType::Vec3:  return "vec3f";
        case ShaderPropertyType::Vec4:
        case ShaderPropertyType::Color: return "vec4f";
        case ShaderPropertyType::Int:   return "i32";
        default:                        return "f32";
    }
}

// 2D twin texture contract: t0..t7 at bindings 0..7 and samplers s0..s7 at 8..15, sampled where GLSL reads
// u_textures[n].
/**
 * The `tN` / `sN` bindings a stage NAMES and has not declared for itself. The engine
 * owns what `tN` means, so it completes the set rather than asking a twin to repeat the
 * convention — an unresolved name is an invalid pipeline that mentions no shader. An
 * already-declared unit is left alone, so a cooked twin assembles unchanged.
 */
std::string wgslReachedTextureDecls(const std::string& header, const std::string& body, bool postProcess) {
    // The engine's header and the shader's body are scanned apart: a body that names a local of its own `s2` (a terrain's third
    // layer) would otherwise take the header's shadow sampler `s2` for a local too, and leave it undeclared.
    u32 reachedTex = 0;
    u32 reachedSam = 0;
    scanWGSLReachedUnits(header.c_str(), reachedTex, reachedSam);
    u32 bodyTex = 0;
    u32 bodySam = 0;
    scanWGSLReachedUnits(body.c_str(), bodyTex, bodySam);
    reachedTex |= bodyTex;
    reachedSam |= bodySam;
    const u64 declared = scanWGSLBindingMask(header.c_str(), 1) | scanWGSLBindingMask(body.c_str(), 1);
    std::string src;
    for (u32 unit = 0; unit < WGSL_MAX_TEXTURE_UNITS; ++unit) {
        const std::string n = std::to_string(unit);
        if ((reachedTex & (1u << unit)) != 0
            && (declared & (u64{1} << textureBindingForUnit(unit))) == 0) {
            // A fullscreen pass reads the scene's DEPTH at the top engine unit, and a
            // depth texture is its own WGSL type with no sampler under it.
            src += "@group(1) @binding(" + std::to_string(textureBindingForUnit(unit)) + ") var t" + n
                 + (postProcess && unit == kSceneDepthUnit ? " : texture_depth_2d;\n"
                                                           : " : texture_2d<f32>;\n");
        }
        if ((reachedSam & (1u << unit)) != 0
            && (declared & (u64{1} << samplerBindingForUnit(unit))) == 0) {
            src += "@group(1) @binding(" + std::to_string(samplerBindingForUnit(unit)) + ") var s" + n
                 + " : sampler;\n";
        }
    }
    return src;
}

// Material texture units take the binding convention in rhi/WgslBindings.hpp, sampler suffixed `_s`. A texture
// only read with textureLoad declares no sampler, so float32 textures stay bindable.
std::string wgslMaterialTextureDecls(const ParsedShader& parsed, const std::string& body, const std::string* only = nullptr) {
    std::string src;
    const u64 declared = scanWGSLBindingMask(body.c_str(), 1);
    for (const auto& p : parsed.properties) {
        if (!p.fromParam || p.type != ShaderPropertyType::Texture || p.textureUnit < 0) continue;
        if (only && only->find(p.name) == std::string::npos) continue;
        const u32 unit = static_cast<u32>(p.textureUnit);
        if ((declared & (u64{1} << textureBindingForUnit(unit))) == 0) src += "@group(1) @binding(" + std::to_string(textureBindingForUnit(unit)) + ") var " + p.name +
               (p.layered ? " : texture_2d_array<f32>;\n" : " : texture_2d<f32>;\n");
        if (body.find(p.name + "_s") == std::string::npos || (declared & (u64{1} << samplerBindingForUnit(unit))) != 0) continue;
        src += "@group(1) @binding(" + std::to_string(samplerBindingForUnit(unit)) + ") var " + p.name +
               "_s : sampler;\n";
    }
    return src;
}

// Blanks a hand-written `layout(std140) uniform <block> {...};` out of a GLSL
// stage: shaders predating the injected block still carry their own, and one
// block declared twice never links. Blanked (not cut) so line remapping lands.
std::string blankUniformBlock(const std::string& src, const std::string& blockName) {
    const std::string needle = "uniform " + blockName;
    const usize at = src.find(needle);
    if (at == std::string::npos) return src;

    const usize lineStart = src.rfind('\n', at) == std::string::npos ? 0 : src.rfind('\n', at) + 1;
    // Only a declaration counts: the same words inside a comment must survive.
    const std::string prefix = src.substr(lineStart, at - lineStart);
    if (prefix.find_first_not_of(" \t") != std::string::npos
        && prefix.find("layout") == std::string::npos) {
        return src;
    }
    const usize open = src.find('{', at);
    if (open == std::string::npos) return src;
    const usize close = src.find("};", open);
    if (close == std::string::npos) return src;

    std::string out = src;
    for (usize i = lineStart; i < close + 2; ++i) {
        if (out[i] != '\n') out[i] = ' ';
    }
    return out;
}

std::string trimWs(const std::string& s) {
    const usize a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return {};
    const usize b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

// An #if / #elif condition over the feature set: defined(NAME), defined NAME, a bare
// NAME (a feature is #defined to 1 on the GLSL side, anything else reads 0), integer
// literals, !, &&, || and parentheses.
class ConditionParser {
public:
    ConditionParser(const std::string& text, const std::unordered_set<std::string>& defined)
        : s_(text), defined_(defined) {}

    bool evaluate() { return orExpr(); }

private:
    void skipWs() { while (i_ < s_.size() && (s_[i_] == ' ' || s_[i_] == '\t' || s_[i_] == '\r')) ++i_; }
    bool eat(const char* tok) {
        skipWs();
        const usize n = std::strlen(tok);
        if (s_.compare(i_, n, tok) != 0) return false;
        i_ += n;
        return true;
    }
    std::string ident() {
        skipWs();
        const usize start = i_;
        while (i_ < s_.size() && (std::isalnum(static_cast<unsigned char>(s_[i_])) || s_[i_] == '_')) ++i_;
        return s_.substr(start, i_ - start);
    }
    bool orExpr() {
        bool v = andExpr();
        while (eat("||")) v = andExpr() || v;
        return v;
    }
    bool andExpr() {
        bool v = unary();
        while (eat("&&")) v = unary() && v;
        return v;
    }
    bool unary() {
        if (eat("!")) return !unary();
        if (eat("(")) {
            const bool v = orExpr();
            eat(")");
            return v;
        }
        const std::string word = ident();
        if (word == "defined") {
            const bool paren = eat("(");
            const bool v = defined_.count(ident()) != 0;
            if (paren) eat(")");
            return v;
        }
        if (!word.empty() && std::isdigit(static_cast<unsigned char>(word[0]))) return std::strtol(word.c_str(), nullptr, 0) != 0;
        return defined_.count(word) != 0;
    }

    const std::string& s_;
    const std::unordered_set<std::string>& defined_;
    usize i_ = 0;
};

// WGSL has no preprocessor, so feature permutations resolve at assembly time over the assembled text, with the
// feature set as the defined names. GLSL keeps real #defines for the driver, so both targets see the same variants.
std::string preprocessConditionals(const std::string& source, const std::vector<std::string>& features) {
    const std::unordered_set<std::string> defined(features.begin(), features.end());
    struct Frame {
        bool parentActive;  ///< Whether the enclosing region emits lines.
        bool taken;         ///< A branch of this #if chain has already emitted.
        bool active;        ///< The current branch emits lines.
    };
    std::vector<Frame> stack;
    auto activeNow = [&]() { return stack.empty() || stack.back().active; };

    std::string out;
    out.reserve(source.size());
    LineReader in(source);
    std::string line;
    while (in.next(line)) {
        const std::string lead = ltrim(line);
        if (lead.rfind("#ifdef", 0) == 0 || lead.rfind("#ifndef", 0) == 0) {
            const bool neg = lead.rfind("#ifndef", 0) == 0;
            const std::string name = trimWs(lead.substr(neg ? 7 : 6));
            const bool parent = activeNow();
            const bool cond = parent && ((defined.count(name) != 0) != neg);
            stack.push_back(Frame{parent, cond, cond});
            continue;
        }
        if (lead.rfind("#if", 0) == 0 && (lead.size() == 3 || lead[3] == ' ' || lead[3] == '\t' || lead[3] == '(' || lead[3] == '!')) {
            const bool parent = activeNow();
            const bool cond = parent && ConditionParser(lead.substr(3), defined).evaluate();
            stack.push_back(Frame{parent, cond, cond});
            continue;
        }
        if (lead.rfind("#elif", 0) == 0 && !stack.empty()) {
            const bool cond = ConditionParser(lead.substr(5), defined).evaluate();
            Frame& f = stack.back();
            f.active = f.parentActive && !f.taken && cond;
            f.taken = f.taken || f.active;
            continue;
        }
        if (lead.rfind("#else", 0) == 0 && !stack.empty()) {
            Frame& f = stack.back();
            f.active = f.parentActive && !f.taken;
            f.taken = true;
            continue;
        }
        if (lead.rfind("#endif", 0) == 0) {
            if (!stack.empty()) stack.pop_back();
            continue;
        }
        if (activeNow()) {
            out += line;
            out += '\n';
        }
    }
    return out;
}

const char* stageName(ShaderStage stage) {
    return stage == ShaderStage::Vertex ? "vertex" : "fragment";
}

/// The camera fog a variant draws itself in place of the full-screen pass (SceneDistanceFog, SceneHeightFog), one kind to a program:
/// code no draw takes still holds a small GPU's registers. HeightVertex costs a pixel one multiply-add; HeightPixel is for triangles
/// too long for that (RenderFrame::heightFogAtVertices), HeightSky for a quad whose corners are nowhere.
enum class SceneFog { None, Distance, HeightVertex, HeightPixel, HeightSky };

static SceneFog sceneFogOf(const ParsedShader& parsed, const std::vector<std::string>& features, ShaderTargetLanguage target) {
    const auto has = [&](const char* name) { return std::find(features.begin(), features.end(), name) != features.end(); };
    if (parsed.domain != "Lit" && parsed.domain != "Unlit") return SceneFog::None;
    if (has("SHADOW_DEPTH") || has("ES_SCENE_DEPTH") || has("ES_VELOCITY") || has("ES_SURFACE_ONLY")) return SceneFog::None;
    if (has("ES_FOG_HEIGHT_SKY")) return SceneFog::HeightSky;
    if (has("ES_FOG_HEIGHT_PIXEL")) return SceneFog::HeightPixel;
    if (has("ES_FOG_HEIGHT_VERTEX")) return SceneFog::HeightVertex;
    // Only GLSL draws a distance fog. A particle writes no depth, so one never fogs it.
    if (target != ShaderTargetLanguage::GLSL_ES300) return SceneFog::None;
    return has("PARTICLE") ? SceneFog::HeightVertex : SceneFog::Distance;
}

/// The colour output a fog can be laid on, or empty where the fragment has none to name or writes a depth of its own.
static std::string sceneFogOutput(const ParsedShader& parsed, const std::vector<std::string>& features) {
    const auto stage = parsed.stages.find(ShaderStage::Fragment);
    if (stage == parsed.stages.end()) return {};
    const auto visible = preprocessConditionals(stage->second, features);
    if (findWord(visible, "gl_FragDepth") != std::string::npos) return {};
    std::string out = glslColourOutput(visible);
    if (!std::all_of(out.begin(), out.end(), isIdent)) out.clear();
    return out;
}

/// createHeightFog without its marched light, resolved on the CPU (PostProcessPipeline::sceneHeightFog). esHeightFogDensity is what a unit
/// of a ray takes out, averaged from the fog's start to the ray's end: it turns only on the heights of the two, so between the corners of a
/// flat ground it is exact.
static constexpr const char* kHeightFogGLSL = R"glsl(
highp float esHeightFogDensity(highp float rayY, highp float len) {
    highp float dirY = rayY / max(len, 1e-6);
    highp float start = u_sceneDistanceFogRange.x;
    highp float rise = dirY * max(len - start, 0.0);
    highp float lower = u_heightFogAir.y + dirY * start + min(rise, 0.0);
    highp float kd = u_heightFogAir.w * abs(rise);
    return u_heightFogAir.x * exp(clamp(-u_heightFogAir.w * lower, -60.0, 60.0)) * (kd < 1e-3 ? 1.0 - 0.5 * kd : (1.0 - exp(-kd)) / kd);
}
// The fog along a ray of that length: its colour, and how much of it stands before what the ray meets.
highp vec4 esHeightFog(highp vec3 dir, highp float len, highp float density) {
    highp float tau = density * max(len - u_sceneDistanceFogRange.x, 0.0);
    highp float opacity = clamp((tau < 1e-3 ? tau * (1.0 - 0.5 * tau) : 1.0 - exp(-tau)) * u_sceneDistanceFogRange.z, 0.0, 1.0);
    highp float glow = clamp(pow(max(dot(dir, u_heightFogSun.xyz), 0.0), u_heightFogSun.w) * u_sceneDistanceFogColor.w, 0.0, 1.0)
        * u_sceneDistanceFogRange.y;
    return vec4(mix(u_sceneDistanceFogColor.rgb, u_heightFogTint.rgb, glow), opacity);
}
)glsl";

/// kHeightFogGLSL's twin.
static constexpr const char* kHeightFogWGSL = R"wgsl(
fn esHeightFogDensity(rayY : f32, len : f32) -> f32 {
    let dirY = rayY / max(len, 1e-6);
    let start = frame.sceneDistanceFogRange.x;
    let rise = dirY * max(len - start, 0.0);
    let lower = frame.heightFogAir.y + dirY * start + min(rise, 0.0);
    let kd = frame.heightFogAir.w * abs(rise);
    return frame.heightFogAir.x * exp(clamp(-frame.heightFogAir.w * lower, -60.0, 60.0)) * select((1.0 - exp(-kd)) / max(kd, 1e-6), 1.0 - 0.5 * kd, kd < 1e-3);
}
fn esHeightFog(dir : vec3f, len : f32, density : f32) -> vec4f {
    let tau = density * max(len - frame.sceneDistanceFogRange.x, 0.0);
    let opacity = clamp(select(1.0 - exp(-tau), tau * (1.0 - 0.5 * tau), tau < 1e-3) * frame.sceneDistanceFogRange.z, 0.0, 1.0);
    let glow = clamp(pow(max(dot(dir, frame.heightFogSun.xyz), 0.0), frame.heightFogSun.w) * frame.sceneDistanceFogColor.w, 0.0, 1.0)
        * frame.sceneDistanceFogRange.y;
    return vec4f(mix(frame.sceneDistanceFogColor.rgb, frame.heightFogTint.rgb, glow), opacity);
}
)wgsl";

/// @p source, an assembled WGSL stage, drawing its height fog as the GLSL epilogues do. Every engine stage hands its varyings over in a
/// VSOut whose `pos` is the position, turned over in y. What a draw covers of its pixel is in the program: WebGPU has no uniform to set it.
static std::string withHeightFogWGSL(const std::string& source, ShaderStage stage, SceneFog fog, const std::vector<std::string>& features) {
    const auto has = [&](const char* name) { return std::find(features.begin(), features.end(), name) != features.end(); };
    std::string out = source;
    if (fog != SceneFog::HeightSky) {
        const usize decl = out.find("struct VSOut {");
        if (decl == std::string::npos) return source;
        out.insert(decl + 14, "\n    @location(14) v_esFog : vec4f,");
    }
    if (stage == ShaderStage::Vertex) {
        if (fog == SceneFog::HeightSky) return source;
        const usize entry = out.find("@vertex fn vs_main(");
        const usize close = entry == std::string::npos ? std::string::npos : out.find(") -> VSOut", entry);
        if (close == std::string::npos) return source;
        const usize open = entry + 18;
        const std::string params = out.substr(open + 1, close - open - 1);
        std::string args;
        for (const auto& p : ShaderParser::splitFeatures(withoutAttributes(params))) args += (args.empty() ? "" : ", ") + trimmed(p.substr(0, p.find(':')));
        out.replace(entry, close - entry, "fn es_sceneMaterialVertex(" + withoutAttributes(params));
        out += std::string(kHeightFogWGSL) + "@vertex fn vs_main(" + params + ") -> VSOut {\n    var o = es_sceneMaterialVertex(" + args + R"wgsl();
    o.v_esFog = vec4f(0.0, 0.0, 0.0, 1.0);
    if (frame.sceneDistanceFogRange.w < 0.5) { return o; }
    let x = vec3f(frame.projection[0].x, frame.projection[1].x, frame.projection[2].x);
    let y = vec3f(frame.projection[0].y, frame.projection[1].y, frame.projection[2].y);
    let w = vec3f(frame.projection[0].w, frame.projection[1].w, frame.projection[2].w);
    let rayX = cross(y, w);
    let ray = (rayX * o.pos.x - cross(w, x) * o.pos.y + cross(x, y) * o.pos.w) / dot(x, rayX);
    let len = length(ray);
    let density = esHeightFogDensity(ray.y, len);
)wgsl" + (fog == SceneFog::HeightPixel ? "    o.v_esFog = vec4f(ray, density);\n" : R"wgsl(    let fog = esHeightFog(ray / max(len, 1e-6), len, density);
    o.v_esFog = vec4f(fog.rgb * fog.a, 1.0 - fog.a);
)wgsl") + "    return o;\n}\n";
        return out;
    }
    const std::string wrapped = wrapFragmentWGSL(out, "es_sceneMaterialFragment", false, false, 0, [&](const std::string& c, const std::string& v) {
        if (v.empty()) return std::string{};
        const std::string covers = has("ES_FOG_COVERS_ALL") || has("ES_OPAQUE") || fog == SceneFog::HeightSky ? "1.0"
            : has("ES_FOG_COVERS_ALPHA") ? c + ".a" : has("ES_FOG_COVERS_NONE") ? "0.0" : "select(1.0, " + c + ".a, " + c + ".a < 0.995)";
        if (fog == SceneFog::HeightVertex) {
            return "    " + c + " = vec4f(" + c + ".rgb * " + v + ".v_esFog.a + " + v + ".v_esFog.rgb * " + covers + ", " + c + ".a);\n";
        }
        const std::string along = fog == SceneFog::HeightPixel
            ? "        let far = length(" + v + ".v_esFog.xyz);\n        let fog = esHeightFog(" + v + ".v_esFog.xyz / max(far, 1e-6), far, " + v + ".v_esFog.w);\n"
              "        let share = fog.a;\n"
            : "        let at = (" + v + ".pos.xy - frame.sceneDistanceFogRect.xy) * frame.sceneDistanceFogRect.zw;\n"
              "        let dir = normalize(perspectiveRayPerViewDepth(at));\n        let far = frame.heightFogAir.z;\n"
              "        let fog = esHeightFog(dir, far, esHeightFogDensity(dir.y * far, far));\n        let share = fog.a * frame.heightFogTint.w;\n";
        return "    if (frame.sceneDistanceFogRange.w > 0.5) {\n" + along + "        " + c + " = vec4f(mix(" + c + ".rgb, fog.rgb * " + covers + ", share), " + c + ".a);\n    }\n";
    });
    return wrapped.empty() ? source : wrapped + (fog == SceneFog::HeightVertex ? "" : kHeightFogWGSL);
}

// The WGSL assembly: twin body behind the injected headers, then the feature preprocessor. headerLineCount is
// exact only for bodies without #if lines.
ShaderParser::AssembledStage assembleWGSLStage(const ParsedShader& parsed,
                                               ShaderStage stage,
                                               const std::vector<std::string>& features) {
    ShaderParser::AssembledStage result;
    if (!parsed.valid) return result;

    auto bodyIt = parsed.wgslStages.find(stage);
    if (bodyIt == parsed.wgslStages.end()) {
        ES_LOG_ERROR("Shader '{}' has no WGSL twin for the {} stage (add '#pragma {} wgsl')",
                     parsed.name, stageName(stage), stageName(stage));
        return result;
    }

    // A `wgsl full` twin is a self-contained program (the cook-generated shape):
    // it carries its own declarations at the engine's binding conventions, so
    // injecting the shared headers would double-declare them.
    auto fullIt = parsed.wgslStageFull.find(stage);
    if (fullIt != parsed.wgslStageFull.end() && fullIt->second) {
        result.source = preprocessConditionals(bodyIt->second, features);
        result.headerLineCount = 0;
        return result;
    }

    TextBuilder assembled;
    u32 headerLines = 0;
    auto inject = [&](const std::string& s) {
        assembled << s;
        headerLines += countNewlines(s);
    };

    const bool lit = parsed.domain == "Lit";
    if (stage == ShaderStage::Fragment && parsed.wgslVertexIsCanonical) {
        // The canonical vertex's varyings; PostProcess reads input and scene as t0 and t1. Only named units are
        // declared, to stay within 16 sampled textures per stage.
        inject(parsed.domain == "PostProcess" ? wgslPPVSOut() : wgslCanonicalVSOut(lit));
    }
    inject(kFrameConstantsWGSL);
    inject(kFrameHeaderWGSL);
    inject(kPerspectiveSceneDepthWGSL);
    inject(kSceneDepthWGSL);
    inject(kTimeHeaderWGSL);
    if (parsed.materialBlockSize > 0) {
        std::string block = "struct MaterialConstants {\n";
        for (const auto& p : parsed.properties) {
            if (!p.fromParam || p.std140Offset < 0) continue;
            block += "    " + p.name + " : " + wgslTypeName(p.type) + ",\n";
        }
        block += "};\n"
                 "@group(0) @binding(1) var<uniform> mc : MaterialConstants;\n";
        inject(block);
    }
    std::string bodyText = bodyIt->second;
    // A hand-written vertex stage says where the shared morph helpers go (see morphHelpersWGSL).
    if (stage == ShaderStage::Vertex) fillHook(bodyText, "@@ES_MORPH@@", morphHelpersWGSL());
    // No hook still clears the marker, as on the GLSL side: what is left must be a shader with no trace of one.
    if (stage == ShaderStage::Vertex && parsed.wgslVertexHook.empty()) fillHook(bodyText, "@@ES_VERTEX_HOOK@@", "");
    if (stage == ShaderStage::Vertex && !parsed.wgslVertexHook.empty()) {
        fillHook(bodyText, "@@ES_VERTEX_HOOK@@", parsed.wgslVertexHook);
        // A material's vertex hook may read its textures too (a height field the surface is lifted by): the ones it names are declared
        // for this stage as well, and the device then makes their bindings visible to it.
        inject(wgslMaterialTextureDecls(parsed, bodyText, &parsed.wgslVertexHook));
    } else if (stage == ShaderStage::Vertex && !parsed.wgslVertexIsCanonical) {
        // Explicit vertex stages (including forward light projection) can sample
        // the same named material textures as canonical displacement hooks.
        inject(wgslMaterialTextureDecls(parsed, bodyText, &bodyText));
    }
    if (stage == ShaderStage::Fragment) {
        inject(R"(
fn sceneFragmentLogDepth(viewDepth : f32, clipPlanes : vec2f, prepass : bool) -> f32 {
    // At extreme clip ratios, fixed-function clipping may round past an authored plane.
    if (!(viewDepth >= clipPlanes.x && viewDepth < clipPlanes.y)) { discard; }
    return sceneLogDepthForRaster(viewDepth, clipPlanes, prepass);
}
)");
        inject(wgslMaterialTextureDecls(parsed, bodyIt->second));
        const bool postLights = parsed.domain == "PostProcess" && parsed.usesLights;
        const bool meshShadows = lit && std::find(features.begin(), features.end(), "ES_RECEIVE_SHADOW") != features.end();
        if (lit || postLights) {
            inject(kLightConstantsWGSL);
            inject(kShadowCascadeWeightWGSL);
            if (postLights || meshShadows) {
                inject(kCloudShadowWGSL);
            }
            else inject("fn cloudShadow3D(worldPos : vec3f, t : i32) -> f32 { return 1.0; }\n");
        }
        if (lit) { inject(kLitHeaderWGSL); inject(WATER_SUN_WGSL); }
        if (postLights) inject(kPostLightHeaderWGSL);
        if (postLights || meshShadows) inject(kSunVisibilityWGSL);
    }
    if (stage == ShaderStage::Fragment || (stage == ShaderStage::Vertex && parsed.name == "Batch")) {
        inject(kColorHelpersWGSL);
    }
    // The records, for a stage that names them — the same question, and the same
    // answer, as the GLSL side. Before the texture completion below, so the unit
    // this reaches for is one of the ones it sees.
    if (stage == ShaderStage::Vertex && namesRecords(bodyIt->second)) {
        inject(instanceRecordWGSL());
    }
    // Last, so it sees every declaration made above as well as the body's own. Read with this variant's features
    // applied: a unit declared behind a feature that is off is not declared (the mesh twin's t5 is the bake's, under
    // MESH_LIGHTMAP), and one reached only behind such a feature is not reached.
    inject(wgslReachedTextureDecls(preprocessConditionals(assembled.str(), features), preprocessConditionals(bodyIt->second, features),
                                   parsed.domain == "PostProcess"));

    fillHook(bodyText, "@@ES_WORLD_VERTEX_DECL@@",
        std::find(features.begin(), features.end(), "ES_VERTEX_WORLD_POSITION") != features.end() ?
            "var<private> es_vertexWorldPosition : vec4f;\n" : "");
    assembled << bodyText;

    result.source = preprocessConditionals(assembled.str(), features);
    if (const SceneFog fog = sceneFogOf(parsed, features, ShaderTargetLanguage::WGSL); fog != SceneFog::None) {
        result.source = withHeightFogWGSL(result.source, stage, fog, features);
    }
    // The Lit header's shadowSpin reads the pixel: the entry hands it over.
    if (stage == ShaderStage::Fragment && lit) result.source = exposeFragCoordWGSL(result.source);
    result.headerLineCount = headerLines;
    return result;
}

}  // namespace

bool ShaderParser::s_linearColor = false;

std::string ShaderParser::canonicalVaryingsWGSL(const ParsedShader& parsed) {
    if (!parsed.valid || !parsed.vertexIsCanonical) return {};
    return wgslCanonicalVSOut(parsed.domain == "Lit");
}

bool ShaderParser::fragmentWritesDepth(const std::string& fragment, ShaderTargetLanguage target,
                                       const std::vector<std::string>& features) {
    if (target == ShaderTargetLanguage::WGSL) {
        return findWord(fragment, "frag_depth") != std::string::npos;
    }
    return findWord(preprocessConditionals(fragment, features), "gl_FragDepth") != std::string::npos;
}

void ShaderParser::setLinearColorSpace(bool linear) { s_linearColor = linear; }
bool ShaderParser::linearColorSpace() { return s_linearColor; }

ShaderParser::AssembledStage ShaderParser::assembleStageEx(const ParsedShader& parsed,
                                                           ShaderStage stage,
                                                           const std::string& platform,
                                                           const std::vector<std::string>& featuresIn,
                                                           ShaderTargetLanguage target) {
    // Color space is a process-wide compile input: set it before shaders compile; changing it needs a reload.
    std::vector<std::string> features = featuresIn;
    if (parsed.lightingDirect && std::find(features.begin(), features.end(), "ES_LIGHT_DIRECT") == features.end()) {
        features.push_back("ES_LIGHT_DIRECT");
    }
    if (parsed.lightingResponse && std::find(features.begin(), features.end(), "ES_LIGHT_RESPONSE") == features.end()) {
        features.push_back("ES_LIGHT_RESPONSE");
    }
    if (s_linearColor
        && std::find(features.begin(), features.end(), "ES_LINEAR") == features.end()) {
        features.push_back("ES_LINEAR");
    }
    // A tangent frame arrives through a varying only a vertex stage that knows about it writes: the engine's own canonical one,
    // or a shader that declares the feature. Any other keeps reading its frame from derivatives, as it always did.
    if (!parsed.vertexIsCanonical
        && std::find(parsed.features.begin(), parsed.features.end(), "MESH_TANGENTS") == parsed.features.end()) {
        features.erase(std::remove(features.begin(), features.end(), std::string("MESH_TANGENTS")), features.end());
    }
    // The mesh's own position is handed down only on the engine's canonical vertex stage, for a mesh draw of a shader that asks for it: it costs a
    // varying, which no other shader should pay.
    const auto has = [](const std::vector<std::string>& list, const char* name) { return std::find(list.begin(), list.end(), name) != list.end(); };
    features.erase(std::remove(features.begin(), features.end(), std::string("MESH_LOCAL_POSITION")), features.end());
    if (parsed.vertexIsCanonical && has(parsed.features, "MESH_LOCAL_POSITION") && has(features, "MESH")) {
        features.push_back("MESH_LOCAL_POSITION");
    }
    features.erase(std::remove(features.begin(), features.end(), std::string("MESH_OBJECT_AXES")), features.end());
    if (parsed.vertexIsCanonical && has(parsed.features, "MESH_OBJECT_AXES") && has(features, "MESH")) {
        features.push_back("MESH_OBJECT_AXES");
    }
    // Procedural mesh hooks may output a position in the renderer's world space.
    // Skinned meshes use their bone pose and have no model-space override.
    features.erase(std::remove(features.begin(), features.end(), std::string("ES_VERTEX_WORLD_POSITION")), features.end());
    const bool canonicalMesh = target == ShaderTargetLanguage::WGSL ? parsed.wgslVertexIsCanonical : parsed.vertexIsCanonical;
    const auto& vertexHook = target == ShaderTargetLanguage::WGSL ? parsed.wgslVertexHook : parsed.vertexHook;
    // An opted-in hook writes coverage into the colour varying's alpha without having it tinted as vertex colour.
    features.erase(std::remove(features.begin(), features.end(), std::string("ES_VERTEX_COVERAGE")), features.end());
    if (canonicalMesh && has(features, "MESH") && !vertexHook.empty() && has(parsed.features, "ES_VERTEX_COVERAGE")) {
        features.emplace_back("ES_VERTEX_COVERAGE");
    }
    if (!vertexHook.empty() && !has(features, "SKINNED") && has(parsed.features, "ES_VERTEX_WORLD_POSITION")
        && ((canonicalMesh && has(features, "MESH")) || has(features, "ES_MATERIAL_VERTEX"))) {
        features.emplace_back("ES_VERTEX_WORLD_POSITION");
    }
    if (target == ShaderTargetLanguage::WGSL) {
        return assembleWGSLStage(parsed, stage, features);
    }
    AssembledStage result;

    if (!parsed.valid) return result;

    auto stageIt = parsed.stages.find(stage);
    if (stageIt == parsed.stages.end()) return result;

    TextBuilder assembled;
    u32 headerLines = 0;

    if (!parsed.version.empty()) {
        assembled << "#version " << parsed.version << "\n";
        ++headerLines;
    }
    // gl_DrawID, for a vertex stage that reads a record (see instanceRecordGLSLDecls).
    if (glslMultiDraw() && stage == ShaderStage::Vertex) {
        const auto named = parsed.stages.find(stage);
        if (named != parsed.stages.end() && namesRecords(named->second)) {
            assembled << "#ifndef VULKAN\n#extension GL_ANGLE_multi_draw : require\n#endif\n";
            headerLines += 3;
        }
    }

    // Feature #defines go right after #version (GLSL requires #version first), so the
    // shader body can #ifdef compile-time variants. Counted into headerLines so the
    // compile-log line remap stays accurate.
    for (const auto& f : features) {
        assembled << "#define " << f << " 1\n";
        ++headerLines;
    }

    // sRGB transfer helpers for every fragment stage in both modes (authored bodies branch on ES_LINEAR), and for
    // Batch's vertex stage, which decodes vertex colors before interpolation. Exact piecewise IEC 61966-2-1, so the
    // CPU-side conversions (light/clear colors) match bit-for-bit within fp32.
    if (stage == ShaderStage::Fragment || (stage == ShaderStage::Vertex && parsed.name == "Batch")) {
        assembled << kColorHelpers;
        headerLines += countNewlines(kColorHelpers);
    }

    assembled << kFrameHeader;
    headerLines += countNewlines(kFrameHeader);
    if (stage == ShaderStage::Fragment) {
        assembled << kFragmentSceneDepth;
        headerLines += countNewlines(kFragmentSceneDepth);
    }

    assembled << kTimeHeader;
    headerLines += countNewlines(kTimeHeader);

    // `#pragma param` values: a std140 MaterialConstants block plus sampler uniforms, shared by both stages. Members
    // say highp, as this precedes the stage's precision line.
    if (parsed.materialBlockSize > 0) {
        assembled << "layout(std140) uniform MaterialConstants {\n";
        ++headerLines;
        for (const auto& p : parsed.properties) {
            if (!p.fromParam || p.std140Offset < 0) continue;
            assembled << "    highp " << glslTypeName(p.type) << " " << p.name << ";\n";
            ++headerLines;
        }
        assembled << "};\n";
        ++headerLines;
    }
    for (const auto& p : parsed.properties) {
        if (p.fromParam && p.type == ShaderPropertyType::Texture) {
            assembled << (p.layered ? "uniform highp sampler2DArray " : "uniform highp sampler2D ") << p.name << ";\n";
            ++headerLines;
        }
    }

    // Lit domain: the LightConstants block and applyLighting2D() are engine-owned so layouts cannot drift. highp is
    // explicit, as this precedes the precision line.

    if (stage == ShaderStage::Vertex) {
        // Every vertex stage, not only the Lit ones: an unlit mesh reads the same
        // record. Spelled twice because the twin generator compiles this under
        // Vulkan semantics, where gl_InstanceID does not exist.
        assembled << "#ifdef VULKAN\n"
                     "#define ES_INSTANCE_ID gl_InstanceIndex\n"
                     "#else\n"
                     "#define ES_INSTANCE_ID gl_InstanceID\n"
                     "#endif\n";
        headerLines += 5;
        // The records themselves, for a stage that names them. Reached-not-declared
        // is how wgslReachedTextureDecls decides the same question: one author for
        // the declaration, rather than a copy in every shader that reads a record.
        if (namesRecords(stageIt->second)) {
            const std::string decl = instanceRecordGLSLDecls();
            assembled << decl;
            headerLines += static_cast<u32>(std::count(decl.begin(), decl.end(), '\n'));
        }
    }
    // Declared by every Lit vertex because every Lit fragment takes it in. One
    // that never fills it reads slot 0 (the fragment clamps), not garbage.
    if (stage == ShaderStage::Vertex && parsed.domain == "Lit") {
        assembled << "flat out highp float v_probeSlot;\n";
        headerLines += 1;
    }

    // Both material and fullscreen lighting read the same packed block and cloud atlas.
    if (stage == ShaderStage::Fragment && (parsed.domain == "Lit" || (parsed.domain == "PostProcess" && parsed.usesLights))) {
        if (parsed.domain == "PostProcess") {
            assembled << "#define ES_POST_LIGHTS\n";
            headerLines += 1;
        }
        assembled << kLightConstantsGLSL << kShadowAtlasGLSL << kShadowCascadeWeightGLSL << kCloudShadowGLSL;
        headerLines += countNewlines(kLightConstantsGLSL) + countNewlines(kShadowAtlasGLSL)
                    + countNewlines(kShadowCascadeWeightGLSL) + countNewlines(kCloudShadowGLSL);
    }
    if (stage == ShaderStage::Fragment && parsed.domain == "Lit") {
        // Emitted only for a variant that has the feature, not behind an #ifdef:
        // a varying declared in dead text still reads as one to a tool that
        // pairs the stages by name, and this one has no vertex output without it.
        if (std::find(features.begin(), features.end(), "MESH_LIGHTMAP") != features.end()) {
            assembled << kLightmapHeader;
            headerLines += countNewlines(kLightmapHeader);
        }
        assembled << kLitHeader << WATER_SUN_GLSL;
        headerLines += countNewlines(WATER_SUN_GLSL);
        headerLines += countNewlines(kLitHeader);
    }

    // The same block for a fullscreen pass that asks for it, with the two questions an effect puts to it.
    if (stage == ShaderStage::Fragment && parsed.domain == "PostProcess" && parsed.usesLights) {
        assembled << kPostLightHeader;
        headerLines += countNewlines(kPostLightHeader);
    }
    if (stage == ShaderStage::Fragment && (parsed.domain == "Lit" || (parsed.domain == "PostProcess" && parsed.usesLights))) {
        assembled << kSunVisibility;
        headerLines += countNewlines(kSunVisibility);
    }

    if (!platform.empty()) {
        auto variantIt = parsed.variants.find(platform);
        if (variantIt != parsed.variants.end()) {
            assembled << variantIt->second;
            headerLines += countNewlines(variantIt->second);
        }
    }

    if (!parsed.sharedCode.empty()) {
        assembled << parsed.sharedCode;
        headerLines += countNewlines(parsed.sharedCode);
    }

    // A shader that writes its own vertex stage can take a material's hook too: it says where with a marker,
    // and the material that borrows the stage supplies the text (see MaterialStore::shadowProgram).
    std::string bodyText = stageIt->second;
    // Replaced even when there is no hook: the marker sits under `#ifdef ES_MATERIAL_VERTEX`, which ANGLE skips, but a
    // phone's GLES driver tokenizes a skipped group too and refuses its '@' ("Unknown character"), so a mesh drawn on the
    // device's own GL (a mini-game, a native GLES host) would not compile.
    if (stage == ShaderStage::Vertex) {
        fillHook(bodyText, "@@ES_VERTEX_HOOK@@", parsed.vertexHook);
        fillHook(bodyText, "@@ES_WORLD_VERTEX_DECL@@",
            has(features, "ES_VERTEX_WORLD_POSITION") ?
                "highp vec4 es_vertexWorldPosition = vec4(0.0);\n" : "");
    }
    // A hand-written vertex stage says where the shared morph helpers go (see morphHelpersGLSL).
    if (stage == ShaderStage::Vertex) fillHook(bodyText, "@@ES_MORPH@@", morphHelpersGLSL());
    const SceneFog fog = sceneFogOf(parsed, features, target);
    const bool heightFog = fog == SceneFog::HeightVertex || fog == SceneFog::HeightPixel || fog == SceneFog::HeightSky;
    const std::string fogOutput = fog == SceneFog::None || (stage == ShaderStage::Vertex && !heightFog)
        ? std::string() : sceneFogOutput(parsed, features);
    const bool fogFragment = stage == ShaderStage::Fragment && !fogOutput.empty();
    const bool fogVertex = stage == ShaderStage::Vertex && !fogOutput.empty() && fog != SceneFog::HeightSky;
    if (fogFragment || fogVertex) {
        assembled << "#ifndef VULKAN\n#define main " << (fogVertex ? "es_sceneMaterialVertex" : "es_sceneMaterialFragment") << "\n#endif\n";
        headerLines += 3;
    }
    assembled << blankUniformBlock(bodyText, "FrameConstants");
    if (fogFragment && heightFog) {
        // What the draw covers of the pixel (DrawList's heightFogDraw): all where it is opaque or its blend multiplies by alpha, its alpha
        // where that is in the colour already, nothing where it only adds light.
        const char* covers = has(features, "ES_OPAQUE") ? "1.0"
            : "(u_esHeightFog < 1.5 ? (ES_FOG_OUT.a < 0.995 ? ES_FOG_OUT.a : 1.0) : u_esHeightFog > 2.5 && u_esHeightFog < 4.5 ? "
              "(u_esHeightFog < 3.5 ? ES_FOG_OUT.a : 0.0) : 1.0)";
        assembled << "\n#ifndef VULKAN\n#undef main\nuniform highp float u_esHeightFog;\n#define ES_FOG_OUT " << fogOutput << "\n";
        if (fog == SceneFog::HeightVertex) {
            // The colour comes with the share already in it, and an alpha of what is let through.
            assembled << "in highp vec4 v_esFog;\nvoid main() {\n    es_sceneMaterialFragment();\n    ES_FOG_OUT.rgb = ES_FOG_OUT.rgb * v_esFog.a"
                      << " + v_esFog.rgb * " << covers << ";\n}\n#endif\n";
        } else {
            assembled << (fog == SceneFog::HeightPixel ? "in highp vec4 v_esFog;\n" : "") << kHeightFogGLSL
                      << "void main() {\n    es_sceneMaterialFragment();\n    if (u_sceneDistanceFogRange.w < 0.5) return;\n"
                      << (fog == SceneFog::HeightPixel ? R"glsl(
    highp float squared = dot(v_esFog.xyz, v_esFog.xyz);
    highp float inverse = inversesqrt(max(squared, 1e-12));
    highp vec4 fog = esHeightFog(v_esFog.xyz * inverse, squared * inverse, v_esFog.w);
)glsl" : R"glsl(
    if (u_esHeightFog < 0.5) return;
    highp vec3 dir = normalize(perspectiveRayPerViewDepth((gl_FragCoord.xy - u_sceneDistanceFogRect.xy) * u_sceneDistanceFogRect.zw));
    highp vec4 fog = esHeightFog(dir, u_heightFogAir.z, esHeightFogDensity(dir.y * u_heightFogAir.z, u_heightFogAir.z));
    fog.a *= u_heightFogTint.w;
)glsl") << "    ES_FOG_OUT.rgb = mix(ES_FOG_OUT.rgb, fog.rgb * " << covers << ", fog.a);\n}\n#endif\n";
        }
    } else if (fogFragment) {
        assembled << R"glsl(
#ifndef VULKAN
#undef main
uniform highp float u_esFogDepthWriter;
void main() {
    es_sceneMaterialFragment();
#ifndef ES_NO_DISTANCE_FOG
    if (u_sceneDistanceFogRange.z <= 0.0 || u_esFogDepthWriter < 0.5) return;
    highp vec2 uv = (gl_FragCoord.xy - u_sceneDistanceFogRect.xy) * u_sceneDistanceFogRect.zw;
    highp float dist;
    if (u_camera.w > 0.5) {
        // Use the fragment's clip W before the depth buffer can round it away.
        dist = length(perspectiveRayPerViewDepth(uv)) / gl_FragCoord.w;
    } else {
        if (gl_FragCoord.z <= 0.5 || gl_FragCoord.z >= 1.0) return;
        dist = length(worldFromDepth(uv, gl_FragCoord.z) - worldFromDepth(uv, 0.5));
    }
    highp float factor = clamp((dist - u_sceneDistanceFogRange.x)
        / max(u_sceneDistanceFogRange.y - u_sceneDistanceFogRange.x, 1e-4), 0.0, 1.0)
        * u_sceneDistanceFogRange.z;
    highp vec3 fog = u_sceneDistanceFogColor.rgb;
#ifdef ES_LINEAR
    fog = srgbToLinear(fog);
#endif
)glsl";
        assembled << "    highp float coverage = " << fogOutput << ".a < 0.995 ? " << fogOutput << ".a : 1.0;\n";
        // ES_NO_DISTANCE_FOG: a frame whose post chain has no distance fog (MeshSceneLighting) leaves the fog out of the program.
        assembled << "    " << fogOutput << ".rgb = mix(" << fogOutput << ".rgb, fog * coverage, factor);\n#endif\n}\n#endif\n";
    }
    if (fogVertex) {
        assembled << "\n#ifndef VULKAN\n#undef main\nuniform highp float u_esHeightFog;\nout highp vec4 v_esFog;\n" << kHeightFogGLSL << R"glsl(
void main() {
    es_sceneMaterialVertex();
    v_esFog = vec4(0.0, 0.0, 0.0, 1.0);
    if (u_esHeightFog < 0.5 || u_sceneDistanceFogRange.w < 0.5) return;
    // Back from clip space, so whatever placed the vertex: linear in the clip position, right for one behind the eye as well.
    highp vec3 x = vec3(u_projection[0].x, u_projection[1].x, u_projection[2].x);
    highp vec3 y = vec3(u_projection[0].y, u_projection[1].y, u_projection[2].y);
    highp vec3 w = vec3(u_projection[0].w, u_projection[1].w, u_projection[2].w);
    highp vec3 rayX = cross(y, w);
    highp vec3 ray = (rayX * gl_Position.x + cross(w, x) * gl_Position.y + cross(x, y) * gl_Position.w) / dot(x, rayX);
    highp float len = length(ray);
    highp float density = esHeightFogDensity(ray.y, len);
)glsl";
        assembled << (fog == SceneFog::HeightPixel ? "    v_esFog = vec4(ray, density);\n}\n#endif\n" : R"glsl(
    highp vec4 fog = esHeightFog(ray / max(len, 1e-6), len, density);
    v_esFog = vec4(fog.rgb * fog.a, 1.0 - fog.a);
}
#endif
)glsl");
    }
    if (stage == ShaderStage::Vertex && namesRecords(stageIt->second)) {
        assembled << instanceRecordGLSLBodies();
    }

    result.source = assembled.str();
    result.headerLineCount = headerLines;
    return result;
}

namespace {

std::string formatRemap(u32 logLine,
                        const std::vector<SourceLine>& stageMap,
                        u32 headerLineOffset,
                        bool parenStyle) {
    if (logLine <= headerLineOffset) return {};
    const u32 bodyLine = logLine - headerLineOffset;
    if (bodyLine == 0 || bodyLine > stageMap.size()) return {};
    const SourceLine& src = stageMap[bodyLine - 1];
    const std::string file = src.file.empty() ? std::string("<main>") : src.file;
    std::string out;
    if (parenStyle) {
        out = file + "(" + std::to_string(src.line) + ")";
    } else {
        out = file + ":" + std::to_string(src.line) + ":";
    }
    return out;
}

bool scanNumber(const std::string& log, usize start, usize& outEnd, u32& outNumber) {
    u32 num = 0;
    usize j = start;
    bool any = false;
    while (j < log.size() && std::isdigit(static_cast<unsigned char>(log[j]))) {
        num = num * 10 + static_cast<u32>(log[j] - '0');
        ++j;
        any = true;
    }
    if (!any) return false;
    outEnd = j;
    outNumber = num;
    return true;
}

}  // namespace

std::string ShaderParser::remapCompilerLog(const std::string& log,
                                           const std::vector<SourceLine>& stageMap,
                                           u32 headerLineOffset) {
    if (log.empty() || stageMap.empty()) return log;

    auto isWordChar = [](char c) {
        return std::isalnum(static_cast<unsigned char>(c)) || c == '_';
    };

    std::string out;
    out.reserve(log.size());
    const usize n = log.size();
    usize i = 0;
    while (i < n) {
        const bool boundary = (i == 0) || !isWordChar(log[i - 1]);
        if (boundary && i + 2 < n && log[i] == '0' && log[i + 1] == ':') {
            usize end = 0;
            u32 num = 0;
            if (scanNumber(log, i + 2, end, num) && end < n && log[end] == ':') {
                std::string rep = formatRemap(num, stageMap, headerLineOffset, /*parenStyle*/ false);
                if (!rep.empty()) {
                    out += rep;
                    i = end + 1;
                    continue;
                }
            }
        }
        if (boundary && i + 2 < n && log[i] == '0' && log[i + 1] == '(') {
            usize end = 0;
            u32 num = 0;
            if (scanNumber(log, i + 2, end, num) && end < n && log[end] == ')') {
                std::string rep = formatRemap(num, stageMap, headerLineOffset, /*parenStyle*/ true);
                if (!rep.empty()) {
                    out += rep;
                    i = end + 1;
                    continue;
                }
            }
        }
        out += log[i++];
    }
    return out;
}

// =============================================================================
// Private Methods
// =============================================================================

void ShaderParser::parseDirective(const std::string& line,
                                  std::string& directive,
                                  std::string& argument) {
    directive.clear();
    argument.clear();

    std::string trimmedLine = trim(line);
    if (trimmedLine.substr(0, 7) != "#pragma") {
        return;
    }

    std::string rest = trim(trimmedLine.substr(7));
    if (rest.empty()) {
        return;
    }

    usize spacePos = rest.find_first_of(" \t");
    if (spacePos == std::string::npos) {
        directive = rest;
    } else {
        directive = rest.substr(0, spacePos);
        argument = trim(rest.substr(spacePos + 1));
    }
}

ShaderProperty ShaderParser::parseParamDirective(const std::string& argument) {
    ShaderProperty prop;
    prop.fromParam = true;

    usize ssPos = 0;
    std::string typeStr;
    prop.name = nextToken(argument, ssPos);
    typeStr = nextToken(argument, ssPos);
    if (prop.name.empty() || typeStr.empty()) {
        prop.name.clear();  // signal invalid → caller drops it
        return prop;
    }
    prop.layered = typeStr == "textureArray";
    prop.type = prop.layered ? ShaderPropertyType::Texture : stringToPropertyType(typeStr);

    // Extract the contents of a `key(...)` clause from the directive argument.
    auto clause = [&](const char* key) -> std::optional<std::string> {
        const std::string token = std::string(key) + "(";
        usize p = argument.find(token);
        if (p == std::string::npos) return std::nullopt;
        usize open = p + token.size();
        usize close = argument.find(')', open);
        if (close == std::string::npos) return std::nullopt;
        return trim(argument.substr(open, close - open));
    };

    if (auto d = clause("default")) prop.defaultValue = *d;
    if (auto u = clause("ui")) prop.ui = *u;
    if (auto u = clause("unit")) prop.worldUnits = *u == "length" ? 1 : *u == "perLength" ? -1 : 0;
    if (auto r = clause("range")) {
        usize comma = r->find(',');
        if (comma != std::string::npos) {
            prop.rangeMin = static_cast<f32>(std::atof(trim(r->substr(0, comma)).c_str()));
            prop.rangeMax = static_cast<f32>(std::atof(trim(r->substr(comma + 1)).c_str()));
            prop.hasRange = true;
        }
    }

    // Default display name: strip a leading u_ and capitalize.
    prop.displayName = prop.name;
    if (prop.displayName.size() > 2 && prop.displayName.substr(0, 2) == "u_") {
        prop.displayName = prop.displayName.substr(2);
    }
    if (!prop.displayName.empty()) {
        prop.displayName[0] = static_cast<char>(std::toupper(prop.displayName[0]));
    }
    return prop;
}

namespace {

/** Whether @p text names @p word as a whole identifier. */
bool namesIdentifier(const std::string& text, std::string_view word) {
    const auto isIdent = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        const bool startOk = at == 0 || !isIdent(text[at - 1]);
        const usize end = at + word.size();
        if (startOk && (end >= text.size() || !isIdent(text[end]))) return true;
    }
    return false;
}

/**
 * The batch units @p text reads through `u_textures`, as a mask: the one a literal index names (`u_textures[0]`), every one of
 * 0..7 where the index is worked out (a merged run of sprites) or the array is handed on whole.
 */
u32 batchUnitsRead(const std::string& text) {
    constexpr std::string_view word = "u_textures";
    const auto isIdent = [](char c) { return std::isalnum(static_cast<unsigned char>(c)) || c == '_'; };
    u32 mask = 0;
    for (usize at = text.find(word); at != std::string::npos; at = text.find(word, at + 1)) {
        usize i = at + word.size();
        if ((at > 0 && isIdent(text[at - 1])) || (i < text.size() && isIdent(text[i]))) continue;
        // A type before the name is its declaration, whose size is no read.
        usize before = at;
        while (before > 0 && std::isspace(static_cast<unsigned char>(text[before - 1]))) --before;
        if (before > 0 && before < at && isIdent(text[before - 1])) continue;
        while (i < text.size() && std::isspace(static_cast<unsigned char>(text[i]))) ++i;
        if (i >= text.size() || text[i] != '[') return 0xFFu;
        const usize close = text.find(']', i);
        if (close == std::string::npos) return 0xFFu;
        u32 index = 0;
        bool literal = close > i + 1;
        for (usize c = i + 1; c < close && literal; ++c) {
            if (std::isdigit(static_cast<unsigned char>(text[c]))) index = std::min(index * 10u + static_cast<u32>(text[c] - '0'), 255u);
            else if (!std::isspace(static_cast<unsigned char>(text[c]))) literal = false;
        }
        if (!literal) return 0xFFu;
        if (index < MATERIAL_TEXTURE_UNIT_BASE) mask |= 1u << index;
    }
    return mask;
}

}  // namespace

/**
 * The units below MATERIAL_TEXTURE_UNIT_BASE a material texture may take on @p shader, as a mask: those the engine binds per draw that
 * this shader never reads. Read are what its domain's injected code takes (Lit: shadow map, reflections, bake, both 2D masks; every
 * mesh: morph deltas) and what its own text names in either language: batch textures (batchUnitsRead), an engine sampler, a `tN`/`sN`
 * unit. A fullscreen pass and the UI reach their low units through their own conventions and keep none free.
 */
u32 ShaderParser::materialOverflowUnits(const ParsedShader& shader) {
    u32 reads = 0;
    if (shader.domain == "Lit") {
        reads = (1u << SHADOW_MAP_TEXTURE_UNIT) | (1u << ENV_MAP_TEXTURE_UNIT) | (1u << MORPH_DELTA_TEXTURE_UNIT)
              | (1u << LIGHTMAP_TEXTURE_UNIT) | (1u << FRAME_SCREEN_TEXTURE_UNIT);
    } else if (shader.domain == "Unlit") {
        reads = 1u << MORPH_DELTA_TEXTURE_UNIT;
    } else if (shader.domain == "PostProcess") {
        // A fullscreen pass is handed its input and the scene on 0 and 1, the shadow atlas and the environment on 2 and 3, and the
        // surface record and the scene's depth on 6 and 7, which its WGSL declares whether it reads them (PostProcessPipeline::renderPass):
        // 4 and 5 are left for a pass with more textures than the units above the base hold (a terrain's surface bake reads eight).
        reads = (1u << 0) | (1u << 1) | (1u << SHADOW_MAP_TEXTURE_UNIT) | (1u << ENV_MAP_TEXTURE_UNIT) | (1u << kGBufferUnit)
              | (1u << kSceneDepthUnit);
    } else {
        return 0;
    }

    std::string glsl = shader.sharedCode + shader.vertexHook;
    for (const auto& [stage, source] : shader.stages) glsl += source;
    for (const auto& [platform, source] : shader.variants) glsl += source;
    std::string wgsl = shader.wgslVertexHook;
    for (const auto& [stage, source] : shader.wgslStages) wgsl += source;
    const std::string both = glsl + wgsl;

    reads |= batchUnitsRead(both);
    for (const EngineSampler& e : ENGINE_SAMPLERS) {
        if (e.unit < MATERIAL_TEXTURE_UNIT_BASE && namesIdentifier(both, e.name)) reads |= 1u << e.unit;
    }
    u32 reachedTex = 0;
    u32 reachedSam = 0;
    scanWGSLReachedUnits(wgsl.c_str(), reachedTex, reachedSam);
    reads |= reachedTex | reachedSam;

    return ~reads & ((1u << MATERIAL_TEXTURE_UNIT_BASE) - 1u);
}

/** The next unit to hand out of @p free (see materialOverflowUnits), highest first, or -1 when none is left. */
i32 ShaderParser::takeOverflowUnit(u32& free) {
    for (i32 unit = static_cast<i32>(MATERIAL_TEXTURE_UNIT_BASE) - 1; unit >= 0; --unit) {
        if ((free & (1u << unit)) == 0) continue;
        free &= ~(1u << unit);
        return unit;
    }
    return -1;
}

void ShaderParser::computeMaterialLayout(ParsedShader& shader) {
    // std140 size/alignment for the supported scalar/vector param types.
    auto sizeAlign = [](ShaderPropertyType t, u32& size, u32& align) {
        switch (t) {
            case ShaderPropertyType::Float:
            case ShaderPropertyType::Int:   size = 4;  align = 4;  break;
            case ShaderPropertyType::Vec2:  size = 8;  align = 8;  break;
            case ShaderPropertyType::Vec3:  size = 12; align = 16; break;
            case ShaderPropertyType::Vec4:
            case ShaderPropertyType::Color: size = 16; align = 16; break;
            default:                        size = 0;  align = 0;  break;
        }
    };
    auto alignUp = [](u32 v, u32 a) -> u32 { return a == 0 ? v : (v + a - 1) & ~(a - 1); };

    // Material texture units start above the batch path's 0..7 slots
    // (must match renderer/MaterialConstants.hpp MATERIAL_TEXTURE_UNIT_BASE). Past
    // those, a texture takes a unit below the base that THIS shader never reads.
    u32 textureUnit = MATERIAL_TEXTURE_UNIT_BASE;
    u32 overflowFree = materialOverflowUnits(shader);
    u32 offset = 0;

    for (auto& p : shader.properties) {
        if (!p.fromParam) continue;  // legacy properties-block entries are reflection-only
        if (p.type == ShaderPropertyType::Texture) {
            p.std140Offset = -1;
            // The top unit is the frame's per-object record, on every mesh shader
            // there is. Handing it out here would bind a material's texture over
            // the records and draw every object at the origin.
            if (textureUnit < MESH_INSTANCE_TEXTURE_UNIT) {
                p.textureUnit = static_cast<i32>(textureUnit++);
                continue;
            }
            const i32 low = takeOverflowUnit(overflowFree);
            if (low >= 0) {
                p.textureUnit = low;
                continue;
            }
            ES_LOG_ERROR("shader {}: texture param \"{}\" finds no free texture unit: units {}..{} are"
                         " taken, and the {} domain leaves none of the engine's units below {} that this"
                         " shader does not read",
                         shader.name, p.name, MATERIAL_TEXTURE_UNIT_BASE, MESH_INSTANCE_TEXTURE_UNIT - 1,
                         shader.domain, MATERIAL_TEXTURE_UNIT_BASE);
            p.textureUnit = -1;
            continue;
        }
        u32 size = 0, align = 0;
        sizeAlign(p.type, size, align);
        if (size == 0) { p.std140Offset = -1; continue; }  // Unknown — not packed
        offset = alignUp(offset, align);
        p.std140Offset = static_cast<i32>(offset);
        offset += size;
    }

    shader.materialBlockSize = (offset == 0) ? 0 : alignUp(offset, 16);
}

ShaderProperty ShaderParser::parsePropertyAnnotation(const std::string& line) {
    ShaderProperty prop;

    usize uniformPos = line.find("uniform");
    if (uniformPos == std::string::npos) {
        return prop;
    }

    std::string afterUniform = trim(line.substr(uniformPos + 7));
    usize spacePos = afterUniform.find_first_of(" \t");
    if (spacePos == std::string::npos) {
        return prop;
    }

    std::string glslType = afterUniform.substr(0, spacePos);
    std::string rest = trim(afterUniform.substr(spacePos));

    usize semicolonPos = rest.find(';');
    if (semicolonPos == std::string::npos) {
        return prop;
    }

    prop.name = trim(rest.substr(0, semicolonPos));

    if (glslType == "float") {
        prop.type = ShaderPropertyType::Float;
    } else if (glslType == "vec2") {
        prop.type = ShaderPropertyType::Vec2;
    } else if (glslType == "vec3") {
        prop.type = ShaderPropertyType::Vec3;
    } else if (glslType == "vec4") {
        prop.type = ShaderPropertyType::Vec4;
    } else if (glslType == "int") {
        prop.type = ShaderPropertyType::Int;
    } else if (glslType == "sampler2D") {
        prop.type = ShaderPropertyType::Texture;
    } else {
        prop.type = ShaderPropertyType::Unknown;
    }

    usize propStart = line.find("@property");
    if (propStart != std::string::npos) {
        usize parenStart = line.find('(', propStart);
        usize parenEnd = line.find(')', parenStart);
        if (parenStart != std::string::npos && parenEnd != std::string::npos) {
            std::string params = line.substr(parenStart + 1, parenEnd - parenStart - 1);

            usize typePos = params.find("type");
            if (typePos != std::string::npos) {
                usize eqPos = params.find('=', typePos);
                if (eqPos != std::string::npos) {
                    usize valStart = params.find_first_not_of(" \t", eqPos + 1);
                    usize valEnd = params.find_first_of(" \t,)", valStart);
                    if (valStart != std::string::npos) {
                        std::string typeVal = params.substr(valStart, valEnd - valStart);
                        prop.type = stringToPropertyType(typeVal);
                    }
                }
            }

            usize defaultPos = params.find("default");
            if (defaultPos != std::string::npos) {
                usize eqPos = params.find('=', defaultPos);
                if (eqPos != std::string::npos) {
                    usize valStart = params.find_first_not_of(" \t", eqPos + 1);
                    usize valEnd = params.find_first_of(",)", valStart);
                    if (valStart != std::string::npos) {
                        prop.defaultValue = trim(params.substr(valStart, valEnd - valStart));
                    }
                }
            }

            usize namePos = params.find("name");
            if (namePos != std::string::npos) {
                usize quoteStart = params.find('"', namePos);
                usize quoteEnd = params.find('"', quoteStart + 1);
                if (quoteStart != std::string::npos && quoteEnd != std::string::npos) {
                    prop.displayName = params.substr(quoteStart + 1, quoteEnd - quoteStart - 1);
                }
            }
        }
    }

    if (prop.displayName.empty()) {
        prop.displayName = prop.name;
        if (prop.displayName.size() > 2 && prop.displayName.substr(0, 2) == "u_") {
            prop.displayName = prop.displayName.substr(2);
        }
        if (!prop.displayName.empty()) {
            prop.displayName[0] = static_cast<char>(std::toupper(prop.displayName[0]));
        }
    }

    return prop;
}

ShaderPropertyType ShaderParser::stringToPropertyType(const std::string& typeStr) {
    if (typeStr == "float") return ShaderPropertyType::Float;
    if (typeStr == "vec2") return ShaderPropertyType::Vec2;
    if (typeStr == "vec3") return ShaderPropertyType::Vec3;
    if (typeStr == "vec4") return ShaderPropertyType::Vec4;
    if (typeStr == "color") return ShaderPropertyType::Color;
    if (typeStr == "int") return ShaderPropertyType::Int;
    if (typeStr == "texture") return ShaderPropertyType::Texture;
    return ShaderPropertyType::Unknown;
}

std::string ShaderParser::trim(const std::string& str) {
    const char* whitespace = " \t\r\n";
    usize start = str.find_first_not_of(whitespace);
    if (start == std::string::npos) {
        return "";
    }
    usize end = str.find_last_not_of(whitespace);
    return str.substr(start, end - start + 1);
}

}  // namespace esengine::resource
