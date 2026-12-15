---
section: Fixed
commits:
  - fix(render): align adjacent UI scissor edges at fractional scales
---
**Adjacent UI masks no longer leave thin gaps or double-blend translucent panels at fractional positions.** Scissor rectangles now round their shared edges to the same pixel, including when a camera renders at reduced resolution. Soft fades still follow the original mask bounds.
