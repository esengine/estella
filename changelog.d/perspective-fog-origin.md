---
section: Fixed
commits:
  - fix(render): measure perspective fog from the camera
---
**Perspective fog stays stable when the near clipping plane moves.** Distance fog and both height fog passes now measure from the camera, so increasing the near clip distance no longer clears fog from geometry that is still visible.
