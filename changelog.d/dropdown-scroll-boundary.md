---
section: Fixed
commits:
  - fix(editor): contain scrolling inside dropdowns and asset pickers
---
**Dropdowns and asset pickers stay open when scrolling reaches their edge.** Wheel and touch scrolling stay inside the popup when it can scroll no farther, so the background does not move underneath it.
