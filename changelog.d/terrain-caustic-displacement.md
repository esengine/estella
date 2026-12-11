---
section: Fixed
commits:
  - fix(terrain): track paint displacement in caustic receivers
---
**Painted terrain updates underwater caustics when its relief changes.** The receiver map now follows the textures that move terrain vertices, including layer weights and displacement masks.
