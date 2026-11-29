---
section: Changed
commits:
  - perf(editor): reuse enabled choices during menu keyboard navigation
---
**Keyboard navigation in long editor menus spends less time finding choices.** Context menus, submenus, and toolbar menus reuse their enabled rows between keystrokes and refresh them as choices are added, removed, or disabled.
