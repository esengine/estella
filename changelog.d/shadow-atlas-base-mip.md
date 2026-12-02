---
section: Changed
commits:
  - perf(render): sample the shadow atlas at its base level
---
**WebGL and WeChat Mini Game spend less GPU time sampling 3D shadows.** The shaders read the shadow atlas at its single texture level, including during soft shadow filtering.
