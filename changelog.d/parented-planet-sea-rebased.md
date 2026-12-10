---
section: Fixed
commits:
  - fix(terrain): preserve parented planet centres after rebasing
---
**Planets and their seas keep their placement in large worlds.** Rendering, the planet registry and collision placement use the same parent-relative centre when render-origin rebasing is enabled.
