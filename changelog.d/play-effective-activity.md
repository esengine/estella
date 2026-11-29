---
section: Fixed
commits:
  - fix(ecs): compose activity switches with scene holds
  - fix(outliner): show effective activity in live worlds
---
**Play and device inspection show which entities are actually active.** The Outliner marks temporarily suspended rows without changing their visibility control, and turning an entity's own switch on respects any scene load or unload still in progress.
