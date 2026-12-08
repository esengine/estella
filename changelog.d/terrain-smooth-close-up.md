---
section: Added
commits:
  - "feat(terrain): the ground between a heightmap's samples can be curved - Smooth on a Terrain, refine on a land's source"
  - feat(terrain): a land with refine is applied at finer cells, curved between its samples
---
**Ground that is round close to.** A Terrain joined its heightmap's samples flat, so a land of 2 m samples was 2 m facets at your feet, and a `cellSize` finer than the heightmap only cut the same facets smaller. `Smooth` on a Terrain curves the ground between samples instead (a cubic through sixteen of them, held so it never rises above or falls below the samples about it), for its mesh, its normals and what stands on it alike. `refine: 2` or `4` on a land's source has `terrain_apply` set cells that much finer than the land's samples with `Smooth` on. Off by default, and for a heightmap over an area: a land written as tiles and a height provider are drawn as before.
