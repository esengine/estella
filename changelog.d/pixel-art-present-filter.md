---
section: Added
commits:
  - "feat(render): a pixel-perfect camera's picture is stretched to the screen by area - each screen pixel averages the texels it covers, so under the design render resolution at a factor that is not whole every texel stays a square with a one-pixel edge"
---
**Pixel art stays square when the `design` render resolution stretches it by a factor that is not whole.** The finished
image used to be stretched with a sharpened Catmull-Rom filter, which suits painted art but softens a pixel-art texel's
edge over two or three screen pixels and makes neighbouring texels look different sizes. Under a camera with
`pixelPerfect` on, the stretch now averages the texels each screen pixel covers: every texel is a square with at most a
one-pixel edge. Other cameras keep the Catmull-Rom filter.
