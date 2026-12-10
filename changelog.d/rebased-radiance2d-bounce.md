---
section: Fixed
commits:
  - fix(render): keep bounced 2D light stable across rebases
---
**2D bounced lighting stays stable when the camera crosses a render-origin boundary.** Walls sample the previous frame's light at the correct position through the change of origin.
