---
section: Fixed
commits:
  - fix(scene): preserve authored sibling order on load
---
**Keep the saved sibling order in scenes and linked prefabs.** Loading honors the parent's child list, including for UI layout and stacking. New or unlisted children follow the listed siblings in entity order.
