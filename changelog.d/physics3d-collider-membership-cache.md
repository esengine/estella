---
section: Changed
commits:
  - perf(physics3d): cache collider candidates for fixed steps
---
**3D physics spends less time finding standalone static colliders.** Fixed steps reuse component membership to skip colliders that already have a rigid body or character controller. Runtime changes to collider ownership still take effect on the next step.
