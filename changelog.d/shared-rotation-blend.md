---
section: Fixed
commits:
  - fix(animation): share normalized rotation blending with camera transitions
---
**Animation and camera blends now use the same shortest rotation.** Grip and pose blends keep a unit quaternion even when animation keys have small rounding errors.
