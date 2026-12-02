---
section: Changed
commits:
  - perf(render): reuse material settings while fitting shadow bounds
---
**Shadow planning does less CPU work when many meshes share materials.** The planner reuses the vertex displacement and hair settings it has already read during the same bounds pass.
