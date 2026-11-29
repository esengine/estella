---
section: Fixed
commits:
  - fix(scene): recheck external entity handles during scene binding
---
**Streamed cell links clear targets destroyed during loading.** When a cell binds a component after yielding between frames, it checks that external targets are still live and leaves empty slots for those that are gone.
