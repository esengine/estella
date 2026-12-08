---
section: Fixed
commits:
  - fix(render): preserve authored scene depth endpoints in shaders
---
**Scene depth reconstruction preserves the camera's near and far boundaries.** Effects can recover a finite far boundary even when the projection matrix rounds it to infinity.
