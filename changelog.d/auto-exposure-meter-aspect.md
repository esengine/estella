---
section: Fixed
commits:
  - fix(render): keep local exposure metering circular in any viewport
---
**Local auto exposure keeps a circular meter in wide and portrait views.** Spot and centre-weighted metering use a radius relative to the camera view's shorter side, keeping bright surroundings from stretching the meter away from the subject.
