---
section: Fixed
commits:
  - fix(prefab): preserve sibling order when instantiating prefabs
---
**Instantiated prefabs keep their authored child order.** Direct instantiation and deferred UI pages apply the same sibling-order overrides as prefabs loaded with a scene.
