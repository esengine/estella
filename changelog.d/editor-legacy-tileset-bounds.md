---
section: Fixed
commits:
  - fix(tilemap): expose resolved tileset ID spans
  - fix(editor): respect inferred tile ID bounds in the painter
---
**The tile painter uses the resolved ID range of the last tileset in a layer.** For older tilesets without an explicit count, the editor uses the same atlas-height calculation as the runtime and updates the range after the atlas changes on disk.
