---
section: Added
commits:
  - feat(modeling): support smooth paint on control cages and fabric
---
**Control cages and fabric panels can blend colors across shared vertices.** Set `smoothColor` to true for continuous gradients in model previews and baked meshes. Hems with trim and solid linings retain their own colors. Existing models keep their original shading.
