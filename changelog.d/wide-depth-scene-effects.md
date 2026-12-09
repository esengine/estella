---
section: Fixed
commits:
  - fix(render): retain precise depth with occlusion, rain and light shafts
---
**Terrain and water stay visible across a wide camera depth range.** Ambient occlusion, rain and light shafts now work with logarithmic depth, reducing broken patches on distant slopes and water surfaces while preserving contact shading and wet surfaces.
