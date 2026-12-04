---
section: Changed
commits:
  - perf(render): cull empty placement sets before resolving draw programs
---
**Empty placement sets skip draw program selection.** When a vegetation or prop set intersects the view but culling leaves no individual instances to draw, the renderer skips looking up the textures and program used to submit its draw.
