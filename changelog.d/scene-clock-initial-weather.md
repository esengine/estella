---
section: Fixed
commits:
  - fix(render): anchor initial weather and daylight to scene time zero
---
**A scene-clock seek before the first frame sets the weather and sun to the requested time.** Weather transitions, daylight and wind-driven clouds start from the authored settings at scene time zero, so an initial seek agrees with seeking after the scene starts.
