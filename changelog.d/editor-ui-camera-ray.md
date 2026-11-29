---
section: Fixed
commits:
  - fix(ui): pick editor UI along the presented camera ray
  - fix(viewport): select world UI at its drawn depth
---
**World-space UI can be selected where it is drawn in perspective views.** The scene viewport and play preview use the same depth-aware UI picker, respect the camera clipping planes, and keep HUD controls first in the selection order.
