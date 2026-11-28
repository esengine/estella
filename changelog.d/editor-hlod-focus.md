---
section: Fixed
commits:
  - fix(editor): keep HLOD selection in sync with the viewport
---
**The HLOD panel clears its selection and viewport ring when a cell disappears.** The cluster does not become selected again if that cell returns. Keyboard activation on a cluster's details button toggles the details without selecting the row.
