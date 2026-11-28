---
section: Changed
commits:
  - perf(scene): skip repeat origin scans on additive loads
---
**Additive scene loads spend less time recording entity origins.** Loads can add origins without scanning every previously loaded entity when nothing was removed, reducing this cost as more scenes or world cells accumulate.
