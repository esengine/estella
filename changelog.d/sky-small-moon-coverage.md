---
section: Fixed
commits:
  - fix(render): preserve small moon coverage across pixels
---
**Small moons keep their brightness as the camera moves.** Wide-angle and low-resolution views now sample the moon's disc over each pixel, keeping it visible as it crosses pixel boundaries.
