---
section: Fixed
commits:
  - fix(terrain): restore resized layer textures after device loss
---
**Terrain textures recover after a source image changes size.** Device recovery uploads each layer array at its repacked dimensions and refreshes the dimensions reported for the existing texture handles.
