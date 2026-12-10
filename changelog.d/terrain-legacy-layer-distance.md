---
section: Fixed
commits:
  - fix(terrain): use each layer's scale for distance blending
---
**Legacy terrain layers now transition to distant textures at their own scale.** Changing the first layer's tile size no longer changes the distance blending of the other layers.
