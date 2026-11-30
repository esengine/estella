---
section: Changed
commits:
  - perf(assets): batch watcher metadata reads before applying changes
---
**Asset refresh handles batches of edits faster.** The editor reads changed files and sidecars together and applies the results in order. New assets are reported even when a directory event in the same batch requires a full rescan.
