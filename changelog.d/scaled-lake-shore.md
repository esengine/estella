---
section: Fixed
commits:
  - fix(water): keep scaled lake shores in world units
---
**Scaled lakes keep their shoreline extension and wave fade at the intended distances.** The water bake and water-body queries use the same world-space distance from the lake outline.
