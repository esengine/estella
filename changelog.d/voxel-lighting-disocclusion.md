---
section: Fixed
commits:
  - fix(render): reject voxel lighting history from occluding surfaces
---
**Voxel lighting updates when a surface is uncovered.** Both compute and fragment paths check the previous surface depth before reusing gathered light, so a moving object no longer leaves its old lighting on the background it reveals.
