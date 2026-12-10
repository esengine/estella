---
section: Fixed
commits:
  - fix(camera): preserve follow and aim offsets in large worlds
---
**Cameras in large worlds keep their subjects in frame.** Follow and Look At use the same rebased positions as the rendered view, including when the camera is mounted under an offset parent.
