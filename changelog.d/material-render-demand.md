---
section: Fixed
commits:
  - fix(render): redraw on-demand frames after material changes
---
**Material edits refresh a still scene in render-on-demand mode.** Scripts can change a shared material's color or texture and see it update on screen, including on instances that inherit the edited value.
