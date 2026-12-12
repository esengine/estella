---
section: Fixed
commits:
  - fix(render): keep ridge silhouettes in the final output transform
---
**Neutral and ACES project output preserve shaded silhouettes against bright skies.** When the rendering chain retains separate sky and geometry coverage, the final tone map processes them independently and combines them in display light.
