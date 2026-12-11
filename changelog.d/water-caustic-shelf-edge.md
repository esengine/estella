---
section: Fixed
commits:
  - fix(water): keep procedural caustics continuous at depth edges
---
**Shallow-water caustics stay lit along submerged ledges.** The water shader uses the depth samples closest to each receiver to reconstruct its surface normal, removing dark seams where one submerged surface ends in front of another.
