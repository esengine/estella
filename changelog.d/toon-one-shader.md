---
section: Changed
commits:
  - "feat(render): a shader can answer for each light itself, and Toon is one shader lit by the engine's own light loop"
  - "feat(render): a Toon shader lights a drawn character in bands - a lit tone, a shade of its own colour and a narrow edge between, told by a place's light over its far side's"
  - "fix(render): the character toon shader is builtin:toon-character, so it no longer replaces the stepped Toon"
  - "feat(render): Toon takes a painted ramp in place of its steps"
  - "feat(render): Toon shades a face from a picture, turned by where the head looks"
  - "feat(render): a shader can draw an outline round its meshes, and Toon does"
  - "feat(modeling): a person can be made in a drawn style, with a face shadow worked out from its own head"
  - "feat(modeling): person_write takes a style - a toon person is drawn with the Toon shader and a face shadow from its own head"
---
**Toon is one shader, lit like every other material — existing Toon materials look different.** `builtin:toon` now counts every lamp the scene has (it stopped at sixteen), and takes the sun's changes under water and the same light culling as Model. `u_shadeColor` now multiplies a lamp's light where the surface is in shade, in place of being added where no lamp reached: under no lamp the surface shows the ambient light only. The first step begins where the surface turns from the lamp (`u_shadeAt`), step edges are never thinner than a pixel, and it takes a normal map, a shade map, a painted ramp and a face-shadow picture that follows the head, and can draw an outline. `person_write` takes `style: "toon"` for a drawn person. A shader of your own can light itself the same way with `#pragma lighting response`.
