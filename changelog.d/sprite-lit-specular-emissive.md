---
section: Added
commits:
  - "feat(render): a lit sprite can shine and glow - the Lit template takes a highlight per 2D light (strength, smoothness, a map) and a glow added after the light (colour, strength, a map), and Lit shaders gain applyLighting2DSpecular, honouring 2D shadows and light layers"
---
**A lit sprite can shine and glow.** The **Lit** sprite material gains a highlight and a glow. `u_specular`,
`u_smoothness` and `u_specularMap` give each 2D light a highlight on the sprite, shaped by its normal map and cut by 2D
shadows and light layers as the diffuse light is; `0` (the default) adds none and costs nothing. `u_emissive`,
`u_emissiveStrength` and `u_emissiveMap` add a glow after the lights, so a window or an eye shows in the dark, and above
1 it blooms. Custom Lit shaders can call the same highlight as `applyLighting2DSpecular`.
