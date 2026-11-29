---
section: Fixed
commits:
  - fix(inspector): resolve entity references to authored IDs
---
**Entity reference pickers omit the prefab preview environment.** Search for a complete ID such as `#7` to select that exact entity, even when the scene also has an entity numbered `70`.
