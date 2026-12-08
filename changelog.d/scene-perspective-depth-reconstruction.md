---
section: Fixed
commits:
  - fix(render): reconstruct scene depth from perspective clip distances
---
**Depth-based effects reconstruct distant perspective surfaces more accurately.** Fog and other effects that read scene depth use the camera's clip distances to recover distances from depth samples, avoiding precision lost when inverting a very wide perspective projection.
