---
section: Fixed
commits:
  - fix(render): meter local exposure before filtering highlights
---
**Thin highlights no longer darken their surroundings more than their area warrants.** Local Exposure averages log luminance from the actual pixels in each meter cell, including partial pixel coverage at odd viewport sizes.
