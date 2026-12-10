---
section: Fixed
commits:
  - fix(render): keep wall rain runoff in place when the render origin moves
---
**Rain stays on the same parts of exposed walls when the render origin moves.** Rivulets keep flowing down the wall across origin changes, including on diagonal walls and at large elevations.
