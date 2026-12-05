---
section: Fixed
commits:
  - fix(render): reject surface fog history along changed camera rays
---
**Fog in front of distant terrain updates when the camera moves out of a nearer shadow.** Perspective and orthographic views check the ray through the fog before reusing lighting from a previous frame.
