---
section: Fixed
commits:
  - fix(outliner): validate drag targets through the scene model
---
**Outliner drop indicators follow the scene hierarchy.** Dragging onto or beside a descendant refuses a move that would create a cycle, and hovering with many selected entities checks the target's ancestor chain once.
