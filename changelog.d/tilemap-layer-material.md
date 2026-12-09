---
section: Added
commits:
  - "feat(tilemap): a tilemap layer draws its tiles with a material - TilemapLayer.material shades every tile as a sprite's material does, through the one reading of a material both share, so tiles take a normal map, glow or any sprite shader"
---
**A tilemap layer can draw its tiles with a material.** `TilemapLayer.material` works as a sprite's `material` does
and takes precedence over `lit`: a layer can use the **Lit** template with a normal map, a glow mask, or any shader a
sprite can. A texture the material reads is sampled at the tileset's coordinates, so it is laid out as the tileset is.
Templates that treat the picture as one sprite (Sway, Outline, UV Scroll) see the whole tileset rather than one tile.
