---
section: Fixed
commits:
  - fix(render): retain height fog glow beyond the volumetric range
---
**Distant height fog keeps its sunlight beyond the volumetric range.** The range limits where fog traces light and shadows, so shortening it no longer removes the sun glow from the rest of a distant ridge.
