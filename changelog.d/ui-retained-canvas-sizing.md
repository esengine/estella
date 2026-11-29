---
section: Changed
commits:
  - perf(ui): reuse resolved Canvas sizes during layout
---
**Auto-sized canvases reuse more of their layout between updates.** The layout engine keeps the resolved canvas size instead of rewriting it twice. A position tween also hands its axis back to layout when it ends, even while another axis is still animating.
