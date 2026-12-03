---
section: Changed
commits:
  - "perf(water): draw distant tiles with a program of their own"
---
**Distant water tiles are drawn by a smaller program.** Past the quality level's `waterNearDistance` (32, 64 or 128 m), whole tiles of a water zone are drawn by the Water shader compiled without the ripple and rain windows, which are only ever near, and with `waterFarReflectionSteps` reflection steps (4, 6 or 8) reaching as far as the near ones. A tile under a ripple window stays near. A project with no quality policy keeps every reflection step and loses only the code no distant pixel runs. `waterNearDistance: 0` draws all of it as before.
