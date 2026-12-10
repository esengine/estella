---
section: Fixed
commits:
  - fix(terrain): refresh planet pages during on-demand rendering
---
**Planet terrain refreshes while the camera is still.** The renderer draws while new planet pages are prepared and displays the finished repaint or atlas without waiting for input.
