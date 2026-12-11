---
section: Fixed
commits:
  - "fix(land): grass a land grows has a Foliage material of its own - without one it stood still and green and never took the land's wash, so a plant's `wash` did nothing to grass"
---
**Grass grown by a land takes the land's colour and sways.** `terrain_apply` gave grass (a plant with `blade`) no material, so
it was drawn still and green and its `wash` of the land's tints did nothing. It now writes a Foliage material beside the land
when the plant names none.
