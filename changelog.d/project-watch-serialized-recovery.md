---
section: Fixed
commits:
  - fix(editor): coalesce watcher recovery during bursts and bulk writes
---
**Repeated watcher overflows share one recovery at a time.** Overflows during a scan queue one follow-up scan, and bulk writes cancel older recovery work so partially written files do not cause an early refresh.
