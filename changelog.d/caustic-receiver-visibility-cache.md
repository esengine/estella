---
section: Changed
commits:
  - perf(render): reuse stable caustic receiver visibility
---
**Water caustics reuse mesh visibility when its capture window and mesh bounds stay the same.** Moving meshes and changes to the capture window are checked against the updated bounds and view.
