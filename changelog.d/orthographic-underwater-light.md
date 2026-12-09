---
section: Fixed
commits:
  - fix(render): evaluate orthographic underwater light per ray
---
**Underwater light fades correctly with depth in an orthographic view.** The underwater effect uses each ray's starting depth and leaves layers behind the camera plane in their original colours.
