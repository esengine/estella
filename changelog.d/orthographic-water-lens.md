---
section: Fixed
commits:
  - fix(render): detect water across orthographic camera planes
---
**Orthographic views show underwater effects when part of the view starts below the waterline.** The water system uses the resolved camera plane, so a wide or rolled camera and the editor preview handle partially submerged views consistently.
