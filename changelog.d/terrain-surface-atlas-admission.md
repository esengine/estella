---
section: Fixed
commits:
  - fix(terrain): keep visible surface pages in full atlases
---
**Full terrain virtual texture atlases retain the nearest baked pages as you move.** New requests keep the pages still needed for nearby terrain and skip allocation attempts for pages beyond the atlas's capacity.
