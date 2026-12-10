---
section: Fixed
commits:
  - fix(render): respect surface coverage when sharpening
---
**Sharpening no longer adds a bright rim to translucent silhouettes.** Compute and fragment sharpening compare neighbouring colours at the same coverage, so transparent space does not add false contrast around the surface.
