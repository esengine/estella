---
section: Changed
commits:
  - perf(render): batch plain shadow casters without surface textures
---
**Solid meshes can share a shadow draw even when their surface textures differ.** The built-in shadow depth pass skips unused surface textures. Cutout shadows and materials that move vertices keep their texture inputs.
