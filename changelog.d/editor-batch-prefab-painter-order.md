---
section: Changed
commits:
  - perf(editor): batch painter order updates during prefab refresh
---
**Refreshing many prefab instances updates painter order once.** Instance overrides, attachments, and the scene's draw order are preserved across the refresh.
