---
section: Fixed
commits:
  - "fix(tilemap): a click of a painting tool that cannot change the layer says why - a locked layer, a palette still loading, an empty brush or a fill onto the brush's own tile did nothing at all, and read as a prefab's tilemap that cannot be painted"
---
**A tile tool that cannot paint says why.** A click on a locked layer, while the palette is still loading, with an empty
brush, or a fill onto the tile the area already holds used to do nothing at all; it now shows the reason, so a locked layer
in a prefab no longer looks like a tilemap that cannot be edited.
