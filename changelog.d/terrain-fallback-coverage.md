---
section: Changed
commits:
  - perf(terrain): reuse page fallback coverage across siblings
---
**Terrain and planet streaming spend less CPU time checking coverage while pages load.** Neighboring pages share the same ancestor checks, preserving the fallback patches and request order.
