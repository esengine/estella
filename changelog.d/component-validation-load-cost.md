---
section: Changed
commits:
  - perf(scene): reduce nested component validation work
---
**Large scenes spend less time validating component fields on load.** The shared validator builds diagnostic paths only when it enters a nested record or reports an error.
