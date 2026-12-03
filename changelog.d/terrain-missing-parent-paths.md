---
section: Changed
commits:
  - perf(terrain): reuse fallback paths through missing pages
---
**Terrain and planet tiles share ancestor lookups during heavy streaming.** When several missing tiles lead through the same missing parent, the engine follows that path once while preserving the page request order.
