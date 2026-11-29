---
section: Fixed
commits:
  - fix(prefab): share entity reference schemas across prefab operations
  - fix(editor): preserve project entity references in prefabs
---
**Prefabs preserve entity references declared by project components.** The editor resolves prefab-local links when opening an instance and saves them as stable member addresses. Local links and scene targets retain their meaning when Play or an exported build allocates new entity IDs.
