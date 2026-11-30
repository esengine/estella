---
section: Fixed
commits:
  - perf(ui): write an auto inset or size limit only over one that was set
---
**Relaying out a large UI after one field changes is faster again.** Every node rewrote its unset insets and size limits
on each pass. On a 2000-node tree one resize fell from 321 µs to 237 µs on the same machine (267 µs in 0.120.0).
