---
section: Fixed
commits:
  - fix(land): erode wears a land the same whatever its resolution - past 513 samples a side its rain falls on that grid and the cut is laid over the whole
---
**A land's `erode` step no longer fades as its resolution is raised.** Its rain is counted in drops a sample, capped at 600 000, and a drop runs forty samples: the same `erode { amount: 1 }` moved the ground of a 4 km land by 10.8 m on average at 513 samples a side, 3.9 m at 1025 and 0.8 m at 2049, so a land shaped at 513 and raised at the end, as the terrain tools advise, lost its gullies. Past 513 samples a side the step now lets its rain fall on a grid of 513 and lays what was cut over the whole land: 10.8, 10.8 and 10.7 m at the three, and the 2049 bake takes 2 s where it took 7. A land of 513 samples or fewer bakes exactly as before. A land saved at 1025 or more is worn deeper the next time it is baked, to what its source gave at 513: things set on it by hand in a scene may want their heights read again.
