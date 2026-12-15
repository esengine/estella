---
section: Fixed
commits:
  - "fix(render): 2D drawn from a render origin that has moved in z stays on its plane - shapes, 2D shadows, light shapes, radiance cascades, tilemaps and 2D lighting stood at the origin's z, and a parallax layer slid by the origin on a rebase"
---
**2D scenes draw the same wherever the render origin stands.** With the render origin on, a 2D camera far enough out
along z moves the origin in z too, and shapes, 2D shadows, shaped 2D lights, 2D global illumination and tilemaps were
drawn on a plane that moved with it, so past the camera's far plane they vanished; 2D lighting was measured from the
same wrong plane. A parallax layer was off by the origin times what it does not keep of its own place. Lit shaders
have `planePosition(v_worldPos)` for the point lighting measures; `vec3(v_worldPos, 0.0)` is that point only while
the origin's z is zero.
