---
section: Changed
commits:
  - "feat(land): grass grows shorter as well as sparser where its map fades - thinned alone, a dense meadow still looked full at half its plants and ended in a line against the ground beside it"
---
**A land's grass fades out at the edge of its map.** Grass made by terrain_apply is as tall as its map says as well as as
thick, so a meadow thins and shortens toward its edge instead of ending in a line against the bare ground; a `noise` in the
map's `where` breaks that edge into clumps. Fields already in a scene take it when the land is applied again, or by
setting the Foliage's Scale Map to the same picture as its Density Map.
