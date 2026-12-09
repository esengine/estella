---
section: Fixed
commits:
  - fix(render): apply AgX in the correct colour space for gamma projects
---
**AgX displays the correct colours and brightness in gamma projects.** It converts the scene to linear light for the view transform and writes the result back in sRGB.
