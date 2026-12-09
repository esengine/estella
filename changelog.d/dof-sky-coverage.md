---
section: Fixed
commits:
  - fix(render): preserve sky coverage through depth of field
---
**Depth of field preserves the sky around blurred silhouettes.** When a scene composites the sky after depth of field, the background stays visible through uncovered pixels and soft edges.
