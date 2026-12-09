---
section: Fixed
commits:
  - fix(terrain): blend paint across the overview transition
---
**Terrain materials fade between detailed pages and the overview.** The transition blends all painted layers, including layers five through eight, and eases material sharpening so it does not create a hard line inside the band.
