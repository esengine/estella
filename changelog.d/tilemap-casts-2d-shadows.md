---
section: Added
commits:
  - "feat(tilemap): a tilemap layer casts 2D shadows - TilemapLayer.castShadows turns the edges between painted and empty cells into occluders, merged along their lines, cast from behind the wall and rebuilt when the tiles change"
---
**A tilemap layer can cast 2D shadows.** With `TilemapLayer.castShadows` on, the walls painted on a layer stop 2D light
as `ShadowCaster2D` occluders would, without placing one per wall: the edges between painted and empty cells cast, merged
along each line, and they follow tile edits (a dug or built wall changes its shadow). A wall stays lit on the side the
light falls on and shadows only what is behind it. The painted cells are walls to 2D global illumination as well,
stopping its light and bouncing it as `ShadowCaster2D` walls do. Any grid: a cell's square, diamond or hexagon.
