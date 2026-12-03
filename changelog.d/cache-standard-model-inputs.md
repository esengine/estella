---
section: Changed
commits:
  - perf(render): reuse standard model material decisions
---
**Repeated model draws reuse their material's standard-lighting decision.** The renderer refreshes it when the material or its shader layout changes, and finds ready standard programs without looking up the general program first.
