---
section: Fixed
commits:
  - fix(foliage): preserve wind sources across origin shifts
---
**Wind wakes and bursts bend foliage at the right place in large worlds.** Foliage samples wind in the renderer's local coordinates, preserving the offsets of parented emitters and keeping the gust aligned across origin shifts.
