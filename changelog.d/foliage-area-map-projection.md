---
section: Fixed
commits:
  - fix(foliage): respect the coverage and footprint of colour maps
---
**Foliage colour maps stay within their intended area.** Plants outside the map retain their material colour, and distant plants use the map's mip levels to keep fine colour details from flickering.
