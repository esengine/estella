---
section: Fixed
commits:
  - fix(render): bound light scattering in dense volumetric fog
---
**Dense volumetric fog keeps its brightness within the light it receives.** Longer sampling steps account for how much light each segment transmits. The renderer stops sampling once the remaining transmission is negligible.
