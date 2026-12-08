---
section: Fixed
commits:
  - fix(render): integrate upper cloud density along the sunlight path
---
**High cloud shadows and height fog account for the lower cloud density at the edges of a layer.** Sunlight now uses the density profile of the part of the layer it crosses, so terrain below thin high clouds retains more light and fog near the top of the layer receives the correct attenuation.
