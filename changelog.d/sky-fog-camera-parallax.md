---
section: Fixed
commits:
  - fix(render): reject sky fog history when the camera changes ray paths
---
**Sky fog updates promptly when a moving camera enters or leaves a shadow.** Perspective views reuse earlier fog lighting only while the finite sampling path still lines up with the previous one.
