---
section: Fixed
commits:
  - fix(render): retain precise scene depth after color-only underlays
---
**Editor grids and color-only guides preserve distant scenery.** Wide perspective cameras keep logarithmic depth after an underlay that draws without depth testing, so terrain and other distant surfaces still cover the guide correctly.
