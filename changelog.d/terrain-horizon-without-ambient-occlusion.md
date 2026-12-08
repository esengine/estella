---
section: Fixed
commits:
  - fix(terrain): keep horizon shadows without ambient occlusion
---
**Turning off baked ambient occlusion keeps distant terrain shadows.** Terrain with both baked horizon textures still lets ridges block low-angle sunlight when ambient occlusion strength is zero. Horizon Shadow controls this direct-light effect independently.
