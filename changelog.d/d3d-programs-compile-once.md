---
section: Fixed
commits:
  - "fix(render): Direct3D compiles each program once - no second colour output where it would be recompiled on the drawing thread"
---
**A browser on Windows no longer freezes the first time a scene draws a large shader.** Shaders compile in the background, yet
frames still stopped for seconds, up to 17 s for the water's program: every program also wrote a second colour output, and
Direct3D compiled it again for that, on the thread that draws. On Direct3D the engine now copies the scene where it needs it
and each program is compiled once. The one cost: there, with MSAA, layered refraction (water or glass with blended
surfaces) can again show wrong sky colour along cut-out and partly covered edges.
