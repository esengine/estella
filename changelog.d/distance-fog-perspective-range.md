---
section: Fixed
commits:
  - fix(render): preserve perspective distance in per-sample fog
---
**Distance fog stays visible on distant perspective surfaces.** On OpenGL paths that apply fog before resolving multisampling, the fog uses the fragment's distance even when its projected depth has lost precision.
