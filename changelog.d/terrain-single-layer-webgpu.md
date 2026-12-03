---
section: Changed
commits:
  - perf(terrain): finish single-layer sampling early on WebGPU
---
**Terrain and planet materials spend less GPU time sampling pixels painted with a single layer on WebGPU.** These pixels finish after sampling that layer with their usual projection and texture detail.
