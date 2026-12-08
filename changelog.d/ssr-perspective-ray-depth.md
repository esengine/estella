---
section: Fixed
commits:
  - fix(render): compare screen-space reflection rays in perspective depth
---
**Screen-space reflections use a consistent depth comparison for perspective cameras.** Reflection rays preserve their depth precision while crossing the screen, and the trace supports logarithmic depth when the renderer uses it.
