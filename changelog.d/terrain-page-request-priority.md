---
section: Changed
commits:
  - perf(terrain): prioritize pending page requests without repeated distance checks
---
**Streaming planet terrain spends less CPU time prioritizing pages.** Planets and flat terrain share the same coarse-first, near-first ordering, and planets wait for available worker slots before sorting requests.
