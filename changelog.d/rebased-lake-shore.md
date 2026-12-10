---
section: Fixed
commits:
  - fix(water): preserve lake shorelines in distant scenes
---
**Small lake shorelines stay visible far from the world origin.** Water tiles retain their local placement, and water shading samples the baked shore field before small offsets can round away.
