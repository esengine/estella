---
section: Fixed
commits:
  - fix(menu): fit context menus in the visible window
  - fix(editor): keep right-click menus clear of window scrollbars
---
**Right-click menus and submenus stay inside windows with classic scrollbars.** They share dropdown positioning bounds and refit if a scrollbar changes the available space while the menu is open.
