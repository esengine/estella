---
section: Changed
commits:
  - perf(water): skip reflection work on absorbing shores
---
**Wavelets update faster along absorbing shores.** The shader skips reflection direction and amplitude sampling when the shore returns no wave energy.
