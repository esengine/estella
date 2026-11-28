---
section: Fixed
commits:
  - fix(editor): discard HLOD builds when their inputs change
---
**HLOD preview generation follows the current world.** Scene, schema or relevant asset edits supersede an in-progress build. The editor stops scheduling obsolete work and refreshes the cluster list without publishing stale results or errors.
