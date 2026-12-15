---
section: Changed
commits:
  - perf(terrain): recheck nearby splits before refitting terrain pages
---
**Moving along terrain detail boundaries takes less CPU time.** The renderer checks nearby patches individually before repeating the full page selection. The same detail distances and page budget still apply.
