---
section: Fixed
commits:
  - fix(terrain): retain coarse planet coverage across camera jumps
---
**Planet terrain stays visible when the camera jumps across the world.** The terrain keeps its coarsest pages in the atlas, so it has complete ground to show while finer pages load at the new location.
