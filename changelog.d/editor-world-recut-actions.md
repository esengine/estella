---
section: Fixed
commits:
  - fix(editor): guard world cell actions during a recut
---
**World cell actions wait for the current partition.** The map and list stay visible while cell actions are disabled during an update. Pressing Enter on a cell's Load or Unload button activates the button and preserves the row selection.
