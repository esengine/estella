---
section: Fixed
commits:
  - "fix(components): the field contract reaches the editor whole - an integer field says it is one, a project component's field metadata and its readonly, transient and world-unit fields are projected as the SDK declares them"
  - "fix(inspector): the inspector and set_field keep to a component's whole field contract"
---
**The inspector edits a component the way the engine reads it.** A field the game writes while it runs (a health component's invulnerable time, a static batch's status) is a status row you can read but not edit, and set_field refuses it; before, it could be edited and saved into the scene. A runtime-only field is no longer offered at all. A whole-number field (a count of frames or particles) is stored whole instead of keeping a fraction the engine drops. A project component's lengths default in the project's units, its map, record and conditional fields appear and hide as declared, as they do for built-in components.
