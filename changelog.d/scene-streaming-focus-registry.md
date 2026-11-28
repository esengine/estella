---
section: Fixed
commits:
  - fix(scene): keep streaming focus bound to its world population
---
**Streaming focus stays at its last position when the followed world is replaced.** A new entity that reuses the old handle only becomes the focus when explicitly followed, preventing the controller from loading cells around the wrong object.
