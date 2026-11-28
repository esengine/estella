---
section: Fixed
commits:
  - fix(editor): keep prefab cache entries tied to their resolved paths
---
**Prefab previews and instance expansion follow UUID changes.** When the asset index points a UUID to a new file, cached documents and pending reads from the old path are no longer used for new lookups.
