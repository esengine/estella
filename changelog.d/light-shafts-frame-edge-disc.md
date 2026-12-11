---
section: Fixed
commits:
  - fix(render): retain ridge occlusion while the sun leaves the frame
---
**Light shafts keep the ridge's shade as the sun moves offscreen.** The transition to estimated open sky starts after the whole solar disc clears the frame, avoiding a flash while its visible edge is still blocked.
