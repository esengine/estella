---
section: Fixed
commits:
  - "fix(water): a zone's ripples are laid along x and z, so a steep face no longer shows its triangles as facets"
---
**The face of a wave no longer breaks into straight-edged facets up close.** On a Water Zone, the ripples' slope was laid out
by a frame read from each triangle's screen derivatives, so a lifted face showed blocks of shade and angular glints with hard
edges. It is now laid along the zone's own axes and is continuous across the mesh.
