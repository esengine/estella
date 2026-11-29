---
section: Fixed
commits:
  - fix(prefab): reject duplicate authored ids during assembly
---
**Prefab loading reports duplicate entity IDs in the source that declares them.** This applies to standalone prefabs, base prefabs, and variant layers. Large variant chains also build fewer temporary indexes during assembly.
