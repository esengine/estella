---
section: Changed
commits:
  - perf(editor): speed up watcher recovery with bounded file reads
---
**Large projects recover faster when the filesystem watcher loses file names.** The editor checks file metadata concurrently with a fixed limit and preserves newer change notifications that arrive during recovery.
