---
section: Fixed
commits:
  - fix(viewport): project UI selection outlines at their drawn depth
---
**UI selection outlines and marquee selection follow the drawn perspective.** The editor and play preview clip UI outlines at the camera planes, and the preview hides drag handles whose centers lie outside the drawn depth range.
