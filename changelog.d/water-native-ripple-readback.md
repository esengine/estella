---
section: Fixed
commits:
  - fix(water): read ripple heights on native renderers
---
**Water ripple height queries now work on native builds.** Objects that sample the ripples can respond to the same disturbances the water draws. Height queries use completed GPU frames, and the renderer skips packing while a previous copy is outstanding.
