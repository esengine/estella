---
section: Fixed
commits:
  - fix(camera): preserve local rig offsets in large worlds
---
**Parented cameras retain small local movements far from the world origin.** When a floating render origin is enabled, the camera and its post-process volumes use the composed rig position before it is rounded to the entity’s single-precision world position.
