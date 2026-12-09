---
section: Fixed
commits:
  - fix(render): preserve scene depth with voxel global illumination
---
**Voxel GI keeps logarithmic depth available in wide views on the compute and fragment paths.** Both paths use the same relative depth comparison when spreading gathered light, so depth edges keep separating nearby surfaces from distant ones.
