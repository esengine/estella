---
section: Fixed
commits:
  - fix(editor): preserve external entity IDs during prefab refresh
---
**Prefab refresh preserves references to scene entities outside the instance.** Large source IDs stay intact, and a newly added prefab member cannot take an ID still named by a scene reference.
