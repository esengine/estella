---
section: Changed
commits:
  - perf(render): reject non-casters before resolving mesh proxies
---
**Scenes with decorative meshes spend less CPU time collecting shadows.** The shadow pass applies each mesh's casting rules before looking up its geometry and transform.
