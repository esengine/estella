---
section: Changed
commits:
  - perf(terrain): share resident page selection with planets
---
**Planet terrain uses less CPU time to select pages that have finished loading.** Flat terrain and planets share the same fallback rules while their pages stream in.
