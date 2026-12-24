---
section: Fixed
commits:
  - "fix(render): a flat view keeps the depth grid of the 3D view beside it"
---
**A map or another flat camera beside a 3D one no longer turns off "Occlusion from the drawn frame".** Under WebGPU and on native builds, the flat view threw away the depth the 3D view was waiting for, every frame, so nothing behind walls was ever left out while both were on screen. Each view now keeps its own.
