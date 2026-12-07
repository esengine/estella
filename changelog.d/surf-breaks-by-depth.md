---
section: Changed
commits:
  - "feat(water): the surf shoals and breaks by the depth of the water under it, and runs in as bores of white water"
---
**Surf breaks where the water is shallow enough to break it, and comes in as rows of white water.** Over ground whose depth the zone knows, a breaker now grows as the water shoals (Green's law), breaks where it would stand taller than 0.78 of the depth and runs on as a bore no taller than that, down to a sheet at the waterline; it used to break in the inner third of its reach whatever lay under it. Inshore of the break the whole surf is foam, a sheet behind each bore thinning into bands and clumps, on a gentle beach as much as on rock: a gentle foreshore now shows a surf zone with several rows of breakers, a steep one a single line. `Waters.sample` reads the same heights, and water with no ground under it is as it was. `surfCrest` and `surfBroken` (waves.ts) say how tall a breaker stands and how much of it has broken at a depth.
