---
section: Fixed
commits:
  - fix(render): apply ACES and Neutral to linear light in gamma projects
---
**ACES and Neutral use the correct colours and brightness in gamma projects.** The output transform and the Tonemap effect apply their curves in linear light, then convert the result to sRGB for the gamma chain.
