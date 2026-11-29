---
section: Fixed
commits:
  - fix(picking): reject invalid rays before testing entity bounds
---
**Invalid picking rays leave the selection empty.** A ray with no direction or non-finite coordinates cannot select an entity, and an invalid distance limit is rejected before the SDK reads the scene.
