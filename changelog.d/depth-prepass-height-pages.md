---
section: Fixed
commits:
  - fix(render): keep height-page terrain in the opaque color pass
---
**Distant terrain keeps its silhouette with the depth prepass enabled.** Meshes whose vertex hooks declare a depth texture write their scene depth in the opaque color pass, preserving the visibility of overlapping terrain patches.
