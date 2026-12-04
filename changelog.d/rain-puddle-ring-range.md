---
section: Fixed
commits:
  - fix(render): measure puddle ring fade from the camera in metres
---
**Distant puddles keep their rain-ring fade when the camera clip plane or project scale changes.** Ring highlights now fade from 12 to 35 metres from the view ray's origin.
