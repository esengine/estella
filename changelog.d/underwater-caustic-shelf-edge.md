---
section: Fixed
commits:
  - fix(water): preserve caustics at underwater depth edges
---
**Underwater caustics stay lit along submerged ledges.** The underwater effect and water surface now share the same edge-aware method for reconstructing the direction of the lit surface from depth.
