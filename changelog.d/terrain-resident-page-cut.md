---
section: Changed
commits:
  - perf(terrain): reuse fully resident page cuts
---
**Flat and planet terrain reuse the visible page selection once it is fully loaded.** Changes to the camera's selection or the atlas refresh the selection and continue to update missing or stale pages.
