---
section: Fixed
commits:
  - fix(camera): draw view transitions on demand
---
**Camera transitions update a still scene with Render on Demand enabled.** View target commands, camera shakes and timeline shots request the frames they need, and the view can return to idle when the motion ends.
