---
section: Added
commits:
  - "perf(render): a sprite is drawn as its picture's outline - the build ships each PNG's convex outline of up to eight corners round everything with alpha, and a Sprite drawing the whole picture with the built-in look draws that fan instead of its rectangle; 32 full-screen lit layers of a round picture cost 3.3 ms where their rectangles cost 6.0"
---
**Sprites shade only around what is drawn.** The build now works out, for each PNG it ships, a convex outline of up to
eight corners round every pixel with any alpha, and a `Sprite` that draws the whole picture is drawn as that outline
instead of its rectangle. The picture is the same; the clear corners are no longer shaded. 2D frames are mostly shading,
so this is time saved in proportion to the area left out: 32 full-screen lit layers of a round picture took 3.3 ms on a
desktop GPU where their rectangles took 6.0 ms. Atlas-packed images, data images, 3D textures and sprites with a material
or a cropped, tiled or sliced picture keep their rectangle. The editor and Play still draw rectangles.
