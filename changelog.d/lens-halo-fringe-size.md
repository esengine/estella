---
section: Fixed
commits:
  - fix(render): keep lens halo colour fringe independent of its radius
---
**Lens flare keeps a consistent colour fringe as the halo radius changes.** The halo and ghosts both measure channel offsets against the shorter side of the frame.
Terrain & Water uses a subtler fringe around bright rain highlights.
