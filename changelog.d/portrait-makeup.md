---
section: Added
commits:
  - "feat(modeling): portrait wears a soft make-up with makeup - lid shadow, under-eye pink, inner-corner light, blush, highlight and contour, each tinting the skin under it"
  - "feat(model): the model tool tells of portrait's makeup and the skin albedo it wants"
---
**A portrait can wear make-up.** `portrait` takes `makeup` (0..1, default 0): a rose-brown shadow over the upper lid that
deepens to the outer corner, pink under the eye, light at its inner corner, blush high on the cheek, light down the bridge,
the forehead and the chin, and shade under the cheekbone and beside the nose. Each layer tints the skin under it, so it
reads the same on any skin tone; the eyelids take it with the face.
