---
section: Changed
commits:
  - perf(terrain): share texel lookup across matching paint maps
---
**Terrain spends less CPU time sampling two weight maps on the same grid.** Matching maps share the texel lookup, and sampling along a texel row or column reads only the two texels involved. Authored maps of different resolutions retain their independent sampling grids.
