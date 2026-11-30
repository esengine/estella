---
section: Fixed
commits:
  - fix(editor): share native tileset text loading
  - fix(tilemap): load native tilesets with a UTF-8 BOM
---
**Native tilesets saved as UTF-8 with a byte-order mark open and export correctly.** The Tileset editor, tile painter, runtime and asset cooker accept the same file encoding and continue to resolve the authored atlas.
