---
section: Changed
commits:
  - perf(streaming): budget component memory capture during cell loads
---
**Large streamed cells spread saved-component tracking over their load budget.** The loader records each entity after its hierarchy is ready, while the cell is still inactive.
