---
section: Fixed
commits:
  - fix(terrain): preserve endless patch placement and detail transitions in large worlds
---
**Fine terrain patches stay in place far from the origin.** Endless terrain keeps nearby patch offsets and detail transitions precise after rebasing, preventing overlapping tiles and missing ground.
