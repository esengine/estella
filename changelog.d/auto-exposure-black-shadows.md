---
section: Fixed
commits:
  - fix(render): meter black shadows in auto exposure
---
**Auto Exposure keeps fully shaded surfaces in its light measurement.** In a backlit scene, a shadow reaching black no longer drops out of the meter and darkens nearby details.
