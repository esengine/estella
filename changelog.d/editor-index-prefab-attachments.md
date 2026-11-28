---
section: Changed
commits:
  - perf(editor): reuse scene child links during prefab refresh
---
**Prefab refresh finds attached entities through the existing scene hierarchy index.** Scene-owned attachments keep their parent links and original order when the prefab changes.
