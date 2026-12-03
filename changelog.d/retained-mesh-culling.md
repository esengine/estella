---
section: Changed
commits:
  - perf(render): cull retained meshes before gathering draw inputs
---
**Large scenes spend less CPU time preparing meshes outside the view.** The renderer can reject retained meshes from their existing bounds before it looks up their placement data or prepares their draws.
