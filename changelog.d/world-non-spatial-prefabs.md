---
section: Fixed
commits:
  - fix(world): keep non-spatial prefab roots in the persistent scene
---
**Streamed worlds keep prefabs without a root Transform in the persistent scene.** Compact instances now follow the same rule as expanded entities, including when an instance removes its root Transform. Non-spatial services stay available as cells load and unload.
