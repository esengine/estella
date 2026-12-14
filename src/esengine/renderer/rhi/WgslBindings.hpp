// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    WgslBindings.hpp
 * @brief   WGSL names of texture units and scanning of group-1 bindings, shared by assembler, backend and twins.
 */
#pragma once

#include "../../core/Types.hpp"

#include <cstdlib>
#include <cstring>

namespace esengine {

/**
 * @brief Group-1 binding of a texture unit. Units 0-7 are the batch stream and take
 *        bindings 0-7; a material's own units start at 8 and take 16 upward, leaving
 *        8-15 for the samplers underneath the first eight.
 */
inline constexpr u32 textureBindingForUnit(u32 unit) { return unit < 8 ? unit : (unit < 16 ? unit + 8 : 32 + 2 * (unit - 16)); }

/** @brief Group-1 binding of a texture unit's sampler (see textureBindingForUnit). */
inline constexpr u32 samplerBindingForUnit(u32 unit) { return unit < 8 ? unit + 8 : (unit < 16 ? unit + 16 : 33 + 2 * (unit - 16)); }

/** @brief Units a `tN` / `sN` name can carry — the batch stream and a material's own. */
inline constexpr u32 WGSL_MAX_TEXTURE_UNITS = 18;

/** @brief Mask of the @group/@binding indices a WGSL source declares; 64 and up ignored. */
inline u64 scanWGSLBindingMask(const char* source, u32 group) {
    if (!source) return 0;
    u64 mask = 0;
    for (const char* p = source; (p = std::strstr(p, "@group(")) != nullptr;) {
        p += 7;
        char* end = nullptr;
        const unsigned long g = std::strtoul(p, &end, 10);
        if (end == p) continue;
        p = end;
        if (g != group) continue;
        const char* b = std::strstr(p, "@binding(");
        if (!b) break;
        b += 9;
        const unsigned long idx = std::strtoul(b, &end, 10);
        if (end == b) continue;
        p = end;
        if (idx < 64) mask |= (u64{1} << idx);
    }
    return mask;
}

/** @brief Units whose tN / sN names a source reaches (not its own locals), so the assembler declares them all. */
inline void scanWGSLReachedUnits(const char* source, u32& textures, u32& samplers) {
    textures = 0;
    samplers = 0;
    if (!source) return;
    const auto isIdent = [](char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
    };
    const auto isSpace = [](char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r'; };
    // Whether the name starting at @p p (ending before @p end) is one the source declares for itself.
    const auto ownName = [&](const char* p, const char* end) -> bool {
        const char* b = p;
        while (b != source && isSpace(b[-1])) --b;
        const char* after = end;
        while (isSpace(*after)) ++after;
        if (b != source && (b[-1] == '(' || b[-1] == ',' || b[-1] == '{') && *after == ':') return true;
        const char* w = b;
        while (w != source && isIdent(w[-1])) --w;
        const usize len = static_cast<usize>(b - w);
        if (len == 3 && std::strncmp(w, "let", 3) == 0) return true;
        if (len == 5 && std::strncmp(w, "const", 5) == 0) return true;
        if (len != 3 || std::strncmp(w, "var", 3) != 0) return false;
        while (w != source && isSpace(w[-1])) --w;
        return w == source || w[-1] != ')';
    };
    u32 ownTextures = 0;
    u32 ownSamplers = 0;
    for (const char* p = source; *p; ++p) {
        if (*p != 't' && *p != 's') continue;
        if (p != source && isIdent(p[-1])) continue;
        char* end = nullptr;
        const unsigned long unit = std::strtoul(p + 1, &end, 10);
        if (end == p + 1 || isIdent(*end)) continue;
        if (unit < WGSL_MAX_TEXTURE_UNITS) {
            (*p == 't' ? textures : samplers) |= (1u << unit);
            if (ownName(p, end)) (*p == 't' ? ownTextures : ownSamplers) |= (1u << unit);
        }
        p = end - 1;
    }
    textures &= ~ownTextures;
    samplers &= ~ownSamplers;
}

}  // namespace esengine
