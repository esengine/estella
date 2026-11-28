---
section: Fixed
commits:
  - fix(editor): refresh tile palettes and collision previews on asset moves
---
**Tile palettes and collision previews follow moved tilesets.** When the asset index resolves a layer's tileset to a new path, the editor reloads that tileset and recalculates the layer's tile ID ranges before showing the new palette.
