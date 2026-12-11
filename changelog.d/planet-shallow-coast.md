---
section: Fixed
commits:
  - fix(terrain): keep planet seas above shallow coasts
---
**Shallow coasts keep their water coverage.** Planet seas use a finer surface near the camera when the regular mesh would dip below the shoreline, including after a live waterline or shallow-depth edit.
