---
section: Fixed
commits:
  - fix(scene): cancel document reads when their scene retires
---
**Unloading a scene cancels its pending document load immediately.** Both direct HTTP reads and asset-backed reads follow the scene's lifetime, so obsolete data and progress cannot interfere with a subsequent load of the same scene name.
