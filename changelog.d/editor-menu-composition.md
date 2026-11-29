---
section: Fixed
commits:
  - fix(editor): preserve menu focus during input composition
---
**Menu focus stays put during text composition.** When an input method handles keys such as Escape or the arrows, those keys no longer dismiss or move focus in open editor menus. After composition, Escape closes the active submenu and returns focus to its parent item.
