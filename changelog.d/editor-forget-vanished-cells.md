---
section: Fixed
commits:
  - fix(editor): forget vanished cells when applying world residency
---
**A world cell that disappears loses its loaded state.** When an edit changes the cell layout, the next load or unload action forgets obsolete cells so they cannot load unexpectedly if they reappear.
