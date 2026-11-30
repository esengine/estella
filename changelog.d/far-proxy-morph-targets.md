---
section: Fixed
commits:
  - fix(editor): show why morphing meshes stay out of HLOD
  - fix(world): keep morphing meshes out of static far proxies
---
**Meshes with morph components stay in their near cells.** Streamed exports preserve their morph weights. The editor names the cluster details button for screen readers and explains why these meshes are excluded from far proxies.
