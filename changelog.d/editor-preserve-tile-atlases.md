---
section: Fixed
commits:
  - fix(editor): preserve tile image dimensions in previews
  - refactor(pipeline): share tile image layout rules with the editor
---
**Tile atlases keep their original grid in the viewport and Play previews.** The editor uses the same tile image dependency rule as export, so texture compression settings no longer resize or alter the pixels of a tile image. Changing a tileset's atlas refreshes affected textures.
