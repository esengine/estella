---
section: Changed
commits:
  - perf(editor): coalesce queued file watcher refreshes
---
**The editor groups file changes that arrive during a slow refresh.** Changes waiting to be processed share an index update, live asset reload, and preview notification, so repeated saves avoid redundant work.
