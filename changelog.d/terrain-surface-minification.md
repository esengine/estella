---
section: Fixed
commits:
  - fix(terrain): filter distant surfaces when baked pages are too fine
---
**Baked terrain no longer produces bands of false colour at grazing angles.** The material blends to its mip-filtered layers when a screen pixel covers several texels of a baked page.
