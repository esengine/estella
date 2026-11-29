---
section: Fixed
commits:
  - fix(editor): retry HLOD mesh reads that produced no triangles
  - chore(editor): ship HLOD empty mesh recovery
---
**The HLOD panel can recover after reading a mesh with no triangles.** Refreshing or rebuilding retries the asset, and the cluster uses the recovered geometry when it becomes available.
