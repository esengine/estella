---
section: Fixed
commits:
  - fix(render): keep light shaft brightness stable across sample counts
---
**Light Shafts keep their brightness as the sample count changes.** Profiles that use fewer samples preserve the authored brightness of open rays, so changing quality does not add an extra wash of light over the scene.
