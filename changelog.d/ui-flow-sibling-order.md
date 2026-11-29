---
section: Fixed
commits:
  - fix(ui): restrict flow reordering to the target siblings
---
**Reordering a UI list preserves the rest of the scene's order.** Play moves the item among its siblings and updates layout without sorting unrelated entities. The live hierarchy and saved scene carry the resulting sibling order.
