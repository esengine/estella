---
section: Fixed
commits:
  - fix(render): composite sky and volume fog before grading
---
**Colour grading preserves distant silhouettes in fog.** When a sky is active, height, froxel and underwater fog finish compositing the sky and surfaces before screen effects such as grading or bloom flatten the image.
