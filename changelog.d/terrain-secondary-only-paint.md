---
section: Fixed
commits:
  - fix(terrain): preserve secondary-only paint when adding the primary map
---
**First strokes preserve existing layers 5–8 when adding a missing primary weight map.** Area heightfields and tiled terrain overviews start that new map empty if the secondary map already exists, so unpainted ground keeps its material after painting and undo.
