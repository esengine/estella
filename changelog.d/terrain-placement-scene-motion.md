---
section: Changed
commits:
  - perf(terrain): reuse stable placement while other entities move
---
**Unrelated scene motion no longer makes steady terrain recheck its render nodes.** Flat terrain and planets still refresh placement when their own nodes or resident pages change.
