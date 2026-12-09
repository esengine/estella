---
section: Fixed
commits:
  - fix(render): preserve distant surfaces in dynamic global illumination
---
**Dynamic GI keeps logarithmic depth available in wide views.** Probe history and half-resolution lighting retain distant surface depths in their existing textures, and the reduced pass covers the last row and column of odd-sized views.
