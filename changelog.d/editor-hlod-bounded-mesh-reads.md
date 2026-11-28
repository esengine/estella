---
section: Changed
commits:
  - perf(editor): read HLOD meshes concurrently within the preload limit
---
**HLOD triangle counts refresh faster when a scene uses many distinct meshes.** The editor reads several mesh assets at once within the engine's preload limit and counts each placed instance in its own cluster.
