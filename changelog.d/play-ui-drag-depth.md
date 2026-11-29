---
section: Fixed
commits:
  - fix(viewport): drag play UI on its rendered depth plane
---
**UI stays under the pointer when dragged in the play preview.** Absolute insets and flow placement use the UI node’s drawn depth, including when a perspective camera moves the node away from the default layout plane.
