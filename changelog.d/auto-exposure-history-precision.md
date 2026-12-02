---
section: Fixed
commits:
  - fix(render): preserve small auto-exposure adjustments
---
**Auto Exposure follows small brightness changes smoothly.** Slow transitions work on 8-bit and half-float render targets, and the camera stores its exposure history in a single texel.
