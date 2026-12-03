---
section: Changed
commits:
  - perf(terrain): reuse native transform reads during node placement
---
**Terrain spends less CPU time placing its visible nodes.** Native builds reuse the transform read buffer, and placement only builds position, scale and tint values when it needs to update a node.
