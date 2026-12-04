---
section: Fixed
commits:
  - fix(render): anchor sky and cloud shadows to the camera
---
**Clouds and cloud shadows stay in place when a perspective camera moves its near clipping plane.** The realtime sky, cloud-shadow map, and fog lighting now share the camera position used by the baked sky.
