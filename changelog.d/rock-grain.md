---
section: Added
commits:
  - "feat(modeling): a rock comes with the grain of its stone - a grey picture that repeats with no seam, speckled, cracked or laminated by its kind, which its material lays over it from three sides"
  - "feat(editor): a rock's grain is written beside it as numbers and named by its material, and the rock guide says what it is"
---
**A rock comes with the grain of its stone.** A rock's mesh holds its cuts and its chips, and from beside it a face of one was a smooth grey: clay. Every model with a `rock` step is now written with `<name>_grain.png`, a grey picture of its stone, and a material that lays it over the rock again and again from the three sides of the world, so it needs no uv and has no seam: speckle where the kind is crystalline (a boulder, a column), hairline cracks where it is brittle, laminations where it is bedded (a slab, a shard, a wall of cliff), which run level on every upright face. The picture repeats every two fifths of the rock's length and its middle grey changes nothing, so the rock keeps its paint and its moss; `tones` sets how much the grain varies the colour and `rough` how much it tilts the light. A source that lays its own `material.detail` keeps it and is given no picture, and `bake-model` writes the same files the editor does.
