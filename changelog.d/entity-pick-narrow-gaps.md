---
section: Fixed
commits:
  - fix(ecs): keep narrow gaps open during entity picking
---
**Viewport selection can reach a mesh through a narrow gap.** The ray test keeps exact edges on world-aligned bounds and allows only for floating-point roundoff when it converts to rotated or sheared coordinates.
