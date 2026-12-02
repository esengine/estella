---
section: Changed
commits:
  - perf(render): reuse nine-slice corners and skip empty light tests
---
**Sprite collection does less work for nine-slice images and scenes without direct lights.** Nine-slice cells share transformed corners, and lit sprites keep their lighting layer without testing each cell when the light list is empty.
