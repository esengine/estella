---
section: Fixed
commits:
  - fix(editor): stabilize drawer controls before keyboard dropdowns open
---
**Dropdowns stay open when used during a drawer's entrance.** Moving keyboard focus to a drawer control settles its position before the dropdown anchors to it, so Escape returns focus to that control.
