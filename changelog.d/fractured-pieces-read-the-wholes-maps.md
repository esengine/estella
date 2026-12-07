---
section: Fixed
commits:
  - "fix(modeling): a fractured model's pieces read the whole's baked maps where the whole does"
---
**The pieces of a fractured model that has a normal bake look like the model they came from.** A piece is drawn with the whole's material, but was built with texture coordinates of its own, so where the whole reads maps laid out for its surface (a normal bake, or an atlas) every piece read those maps at the wrong texels: speckled skin and speckled cuts. A piece's skin now reads exactly what the whole reads there, a vertex the cut made on the skin taking its place between the whole's; a cut face, which no map was laid out for, reads the one texel of the skin nearest it and is shaded by the way it faces, tinted by the `fracture` step's colour over the skin's (so it can be darker than the skin, not lighter). A model with no such maps is cut as before.
