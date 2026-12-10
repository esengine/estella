---
section: Fixed
commits:
  - fix(render): preserve HDR hue in compute sharpening
---
**Compute sharpening preserves the colour of bright HDR edges.** It now uses the same half-float range fitting as fragment sharpening, so highlights keep their hue through later grading and tone mapping.
