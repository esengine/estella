---
section: Fixed
commits:
  - fix(render): refresh planet cloud shadows when the camera moves
---
**Planet cloud shadows update as the camera crosses the local horizon.** Moving around a spherical world refreshes the shadow tile when its cloud plane changes, so the ground follows the sky on the first frame.
