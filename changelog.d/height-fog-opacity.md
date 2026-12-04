---
section: Fixed
commits:
  - fix(render): apply height fog opacity to volumetric sunlight
---
**Height Fog's Max Opacity also dims volumetric sunlight.** Lowering the setting reduces the fog glow around silhouettes. At zero the renderer skips both height fog passes.
