---
section: Fixed
commits:
  - fix(editor): refresh tile atlas previews on asset rebind
  - fix(editor): ship live tile atlas preview rebinding
---
**Tile atlas previews follow texture moves while the panels stay open.** The Tileset editor and Tilemap Painter now refresh their atlas images when the asset index resolves the texture to a different path.
