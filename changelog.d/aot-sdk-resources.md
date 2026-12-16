---
section: Added
commits:
  - "feat(aot): a system over one of the SDK's resources compiles - Physics3DDebugDraw, NavDebugDraw, ScreenLayout and the other all-scalar ones reach the compiler from the generated table, mirrored like a project's own resource"
---
**Compiled systems can use the SDK's own resources.** A system reading or writing `Physics3DDebugDraw`, `Physics2DDebugDraw`, `NavDebugDraw`, `ScreenLayout`, `ScreenScaling` or another SDK resource whose fields are all numbers and booleans used to stay interpreted, because the compiler only knew resources the project declared. It now knows them, and a compiled system reads and writes them as it does the project's own.
