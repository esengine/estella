---
section: Added
commits:
  - feat(land): a land's noise can be laid as worn ground - finer hills thinner where the broader ones stand steep, and no grain along the grid
  - feat(terrain): terrain_write offers the worn noise, and the mountains guide starts from it
---
**A land's `noise` step takes `worn`, for hills whose slopes are clean before any water runs.** The noise a land is built from was the same roughness everywhere, on a crest as down a slope, and its folds lined up with the grid they were made on. With `worn` 0..1 each finer fold is laid thinner where the broader ones already stand steep and is turned against the one before, so slopes run cleaner than the crests and the flats. It is another noise: the same seed gives other hills, and a `noise` step without `worn` bakes as it did.
