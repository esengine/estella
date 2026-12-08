---
section: Fixed
commits:
  - fix(render): refresh depth occlusion for edited mesh instances
---
**Reveal objects when instanced occluders move or disappear.** A placement-set edit invalidates old depth, and the depth grid ignores moving instances across the full extent of their batch.
