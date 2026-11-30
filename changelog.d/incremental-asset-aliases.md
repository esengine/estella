---
section: Fixed
commits:
  - fix(assets): preserve asset identity when watcher paths are aliased
---
**Asset refresh preserves UUIDs when file events arrive through a directory alias.** The editor refresh follows the full scanner's directory rules, and removes stale asset entries when a directory replaces a file.
