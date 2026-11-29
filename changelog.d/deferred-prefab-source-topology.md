---
section: Fixed
commits:
  - fix(prefab): validate authored topology before deferring children
---
**Deferred prefabs report broken child links and duplicate entity IDs during scene loading.** Repeated mounts of the same deferred prefab reuse its validated root during the expansion pass.
