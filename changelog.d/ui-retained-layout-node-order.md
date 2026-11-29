---
section: Changed
commits:
  - perf(ui): reuse Yoga node order between layout passes
---
**Incremental UI layout reuses the resolved Yoga node order.** The engine rebuilds this lookup when controls are added, moved or removed and reuses it for ordinary style and size edits.
