---
section: Fixed
commits:
  - fix(export): include post-process effects authored on prefab instances
---
**Keep prefab instance post-processing in exported builds.** Packaging detects effects added through a prefab instance override, even when the source prefab has an empty effect list.
