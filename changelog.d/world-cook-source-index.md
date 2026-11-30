---
section: Fixed
commits:
  - fix(world): use current source identities for streamed exports
---
**Streamed world exports use current prefab and mesh locations.** World declaration checks see assets added since the editor's last scan, and far proxies retain registered meshes without an extension.
