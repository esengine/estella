---
section: Fixed
commits:
  - fix(editor): keep title menu navigation after a command is withdrawn
---
**The title menu keeps keyboard navigation when a plugin withdraws a command.** If the focused command disappears while the menu stays open, focus moves to an available option. Switching title menus uses the choices from the newly opened menu.
