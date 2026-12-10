---
section: Fixed
commits:
  - fix(terrain): keep distant hex tiling stable across origin shifts
---
**Hex-tiled terrain keeps the same pattern as the camera moves through large worlds.** The colour, relief and displacement passes use stable cell identities when the renderer changes its origin.
