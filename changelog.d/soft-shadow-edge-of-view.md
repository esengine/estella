---
section: Fixed
commits:
  - "fix(render): a caster just outside the view still counts for the soft edge of a shadow in it"
---
**Soft shadows no longer change at the edge of the screen as the camera turns.** A sun's shadow map leaves out what throws no shadow into view. A soft edge is worked out from what the map holds around it, up to `shadowSearchRadius` texels away, and a mesh whose own shadow fell just outside the view was left out although an edge inside it was still softened by it. The map now keeps what stands that much further out.
