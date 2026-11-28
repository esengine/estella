---
section: Changed
commits:
  - perf(editor): remove refreshed prefab members in one pass
---
**Large prefab refreshes spend less time removing old members.** The editor removes each instance's old entity rows in one pass while preserving the order and parent links of surviving entities.
