---
section: Fixed
commits:
  - fix(terrain): keep orthographic streaming inside the camera depth range
---
**Endless ground stays visible when an orthographic camera rises or looks toward the horizon.** The terrain keeps its streaming centre within the camera's depth range, including when the centre ray would meet the ground beyond a clip plane.
