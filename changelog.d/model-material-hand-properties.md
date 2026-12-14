---
section: Fixed
commits:
  - "fix(modeling): keep what was set on a model's material by hand when the model is baked again - a fade near the camera, a tint or a stronger normal map went every time the model changed"
---
**Baking a model again keeps what you set on its material by hand.** A bake writes the model's `.esmaterial` whole, so a property added to it afterwards (a fade near the camera, a tint, a stronger normal map) was lost each time the model was rebaked, in the editor and with `estella bake-model`. A property the bake does not write now stays, as long as the material keeps the same shader. Properties the bake does write still come from the model's source.
