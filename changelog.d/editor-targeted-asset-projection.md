---
section: Changed
commits:
  - perf(editor): reuse scene asset references during live refresh
---
**Asset refreshes do less work in large scenes.** The editor tracks which live components reference each asset, so repeated refreshes can update the affected components without scanning the entire scene each time.
