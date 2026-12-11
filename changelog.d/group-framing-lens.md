---
section: Fixed
commits:
  - fix(camera): release group framing zoom when tracking ends
---
**Group framing gives the lens back when tracking ends.** Removing framing or losing its targets restores the camera's own orthographic size or field of view. Dolly limits use the camera's own field of view, so a temporary zoom does not become the next dolly's starting lens.
