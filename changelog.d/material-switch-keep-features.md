---
section: Fixed
commits:
  - fix(render): preserve shader features when recompiling material switches
---
**Changing a material switch keeps the shader's active features.** Material instances keep their existing shader features when they switch to another permutation at runtime.
