---
note: Grass is grown by the GPU
commits:
  - "perf(foliage): a cell of GPU-grown grass draws only the blades that stand in it, through a mesh that borrows the field's patch of blades and holds indices of its own - every cell drew the whole patch and folded the blades its grid had none of, over half a meadow's triangles"
---
