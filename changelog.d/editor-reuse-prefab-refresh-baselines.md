---
section: Changed
commits:
  - perf(editor): reuse captured prefab versions during live refresh
---
**Shared nested prefabs reuse their source versions during refresh.** Instances compare overrides against the version they were opened from, and each captured version is prepared only once per refresh.
