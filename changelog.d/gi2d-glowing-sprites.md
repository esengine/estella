---
section: Added
commits:
  - "feat(render): a sprite whose material glows lights the 2D GI - where a Lit material's emissive shows on its picture, that pixel is an emitter of its glow, with no Emitter2D to place, scaled by GlobalIllumination2D.emissive"
---
**Glowing sprites light the scene in 2D global illumination.** A sprite with a Lit material's emissive gives that glow to
the 2D global illumination wherever it shows on its picture. A lava tile's cracks, a lit window or a sign now lights what
is round it, with no `Emitter2D` to place or outline to trace. `GlobalIllumination2D.emissive` scales it, and 0 leaves it
out.
