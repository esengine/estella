---
section: Fixed
commits:
  - fix(camera): keep invalid clip planes from erasing the scene
---
**A camera still draws the scene when a clip plane is invalid.** Perspective views recover from a zero near plane or an invalid far plane. Orthographic views recover their default depth range when the far plane is invalid.
