---
section: Fixed
commits:
  - fix(prefab): honor removals inside deferred slots
---
**Deferred prefab pages honor scene removals.** Opening a scene page or a nested page on demand preserves the saved structure. Deleting a nested slot also removes its deferred record.
