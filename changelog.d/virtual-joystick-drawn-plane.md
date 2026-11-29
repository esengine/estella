---
section: Fixed
commits:
  - fix(ui): track virtual joysticks in drawn coordinates
---
**Virtual joysticks follow their drawn surface.** Touch direction and strength follow a tilted Canvas. Follow mode keeps the starting touch position even when the finger has already moved by the first frame.
