---
section: Fixed
commits:
  - fix(terrain): use the full baked page on clipped terrain patches
---
**Baked terrain retains more detail along finite terrain boundaries.** Each surface page covers the visible part of its mesh patch, so a patch clipped to a narrow strip uses the full page resolution.
