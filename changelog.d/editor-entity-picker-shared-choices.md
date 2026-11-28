---
section: Changed
commits:
  - perf(editor): reuse scene choices in entity reference pickers
---
**Entity reference dropdowns reopen faster in large scenes.** They reuse the scene's choice records when opening or filtering. The list refreshes when entities are renamed, moved or removed.
