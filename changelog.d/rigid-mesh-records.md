---
section: Changed
commits:
  - perf(render): cache rigid mesh transforms in instance record layout
---
**Scenes with many stationary meshes spend less CPU time preparing each view.** The renderer keeps model and normal transforms in the format the GPU reads, so moving the camera no longer repacks the same rows for every visible mesh.
