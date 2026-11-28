---
section: Fixed
commits:
  - fix(editor): keep submenu focus visible after scrolling
---
**Keyboard focus stays in view when a submenu scrolls away.** If scrolling hides the submenu’s opening row, the submenu closes and focus moves to an available action in the visible part of the parent menu without moving the scrollbar.
