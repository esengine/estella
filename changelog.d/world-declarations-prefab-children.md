---
section: Fixed
commits:
  - fix(world): detect streamed declarations on compact prefab children
---
**Play and export detect StreamedWorld declarations on prefab children.** Nested and scene-added members are checked after instance edits. Misplaced or competing declarations identify the affected prefab address instead of quietly bypassing streaming checks.
