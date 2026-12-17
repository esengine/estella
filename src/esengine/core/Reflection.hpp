// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Reflection.hpp
 * @brief   Annotation macros the binding generator (EHT) reads; they expand to nothing.
 *
 * ES_PROPERTY is the single authoring site for a field's editor and serialization
 * metadata: EHT generates both the TS metadata and the C++ editor schema from it.
 * Malformed known metadata (a non-numeric min=, slider without a range, a
 * invalidates= / normalized_of= naming no field) is a hard EHT error. Vocabulary:
 *
 * Semantics:
 * - asset=<type>     : asset reference (texture, material, font, audio, spine_skeleton, spine_atlas)
 * - animatable       : keyframeable via the Sequencer/timeline
 * - anim_override    : field may be tween-driven; layout must not clobber it
 * - anim_flag=<flag> : animation side-effect flag (e.g. ANIM_POS_X on UINode)
 * - entity_ref       : entity reference (remapped on scene load / instancing)
 * - readonly         : not editable in the inspector
 *
 * Editor presentation:
 * - min=<n> / max=<n> / step=<n> : numeric range and scrub granularity
 * - slider             : render as a slider (requires both min= and max=)
 * - unit=<s>           : unit suffix shown after the value (e.g. °, px, %)
 * - label=<s> / tooltip=<s> : human label / hover text
 * - category=<s>       : inspector group header
 * - advanced           : tuck behind an "advanced" fold
 * - enum_source=<name> / bitmask_source=<name> : editor-resolved option/label source
 * - normalized_of=<field> : a fraction of that same-typed sibling, so the editor can
 *                           offer a pixel view of it
 *
 * Serialization / runtime policy:
 * - invalidates=<field> : after an editor set, flip <field> so the owning system
 *                         re-runs its load path next tick
 * - skip_serialize      : omit from scene serialization (runtime-only state)
 * - replicated          : eligible for network replication (reserved)
 *
 * Example: `ES_PROPERTY(min=0, max=180, unit="°", advanced, category="Spot")`.
 */
#pragma once

// =============================================================================
// Reflection Macros
// =============================================================================

/**
 * `ES_COMPONENT(renderable=<field>, transient)` states what is true of the
 * component, read by both realms from the generated `COMPONENT_META`. `renderable`
 * names the bool gating its drawing (an EHT error unless it exists). `stability=
 * public|beta|experimental` tiers the generated `<Name>Data`; untagged is experimental.
 */
#define ES_COMPONENT(...)

/** Exposes a field to scripts; see the file header for the vocabulary. */
#define ES_PROPERTY(...)

#define ES_METHOD(...)

/**
 * `stability=public|beta|experimental` tiers the generated enum; untagged is
 * experimental. An enum weaker than the component naming it leaves a hole in
 * that component's promise.
 */
#define ES_ENUM(...)

/**
 * Marks a constant that crosses the boundary, so EHT emits its TS twin and adds
 * it to the ABI layout hash: a hand-copied mask drifts silently. `ts=<Name>`
 * renames the generated symbol; `hex` emits the value as hex.
 */
#define ES_CONST(...)

#define ES_ENUM_VALUE(name)

// =============================================================================
// Metadata Extraction Markers
// =============================================================================

#define ES_REFLECT_BEGIN

#define ES_REFLECT_END

// =============================================================================
// Type Traits for Reflection
// =============================================================================

namespace esengine {

/** Specialized by the binding generator for each ES_COMPONENT type. */
template<typename T>
struct is_component : std::false_type {};

template<typename T>
inline constexpr bool is_component_v = is_component<T>::value;

/** The script-side name; specialized by the binding generator for each ES_COMPONENT type. */
template<typename T>
inline constexpr const char* component_name() {
    return "UnknownComponent";
}

}  // namespace esengine
