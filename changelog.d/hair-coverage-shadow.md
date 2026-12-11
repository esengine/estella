---
section: Fixed
commits:
  - fix(render): honor strand coverage maps in hair shadows
---
**Hair cards cast shadows through their strand coverage texture.** The shadow pass now samples the same coverage mask and mip bias as the surface, so invisible parts of a card leave the ground lit.
