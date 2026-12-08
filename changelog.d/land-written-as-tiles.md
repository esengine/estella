---
section: Added
commits:
  - feat(land): a land's source can ask for its ground as tiles
  - feat(terrain): a land with tiles is written as a .esterrain and applied from it
---
**A large land can be written as tiles.** The terrain tools always wrote a land's ground as one heightmap and its splatmaps, which a Terrain holds whole in memory however large the land. `tiles: true` on a land's source writes it as a `.esterrain` instead (the tiles, an overview and their splatmaps in a `<land>_tiles` folder beside the source), and `terrain_apply` points the Terrain at it: the tiles near where the ground is looked at are read and those far off let go, with the overview for the rest. For a land of 2049 or 4097 samples a side; a land without `tiles` is written as before. Resolution still stops at 4097: a land of 4097 takes 24 s and 760 MB to bake, and four times that would not fit.
