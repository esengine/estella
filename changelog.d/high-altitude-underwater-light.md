---
section: Fixed
commits:
  - fix(water): retain fractional rest levels in underwater lighting
---
**Underwater light keeps its intended falloff at high elevations.** Water bodies retain the fractional part of their rest level when the underwater pass shades submerged geometry.
