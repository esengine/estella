---
section: Fixed
commits:
  - fix(render): stabilize subpixel atmospheric sun discs
---
**Small suns stay visible as they move across the screen.** The atmosphere shader distributes the light of a sun smaller than a pixel among the pixels it covers, avoiding a bright flash followed by a missing disc.
