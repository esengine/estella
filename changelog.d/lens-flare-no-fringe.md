---
section: Changed
commits:
  - perf(render): reuse lens flare samples without colour fringing
---
**Lens flare uses fewer texture samples when Colour Fringe is zero.** Its ghosts and halo reuse the same brightness samples across colour channels.
