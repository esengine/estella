---
section: Fixed
commits:
  - fix(render): keep light shaft coverage on depth-only camera overlays
---
**Light shafts respect translucent foregrounds in a camera that clears only depth.** The renderer clears the foreground camera’s private colour buffer to transparent and reads its coverage before compositing it over the scene underneath.
