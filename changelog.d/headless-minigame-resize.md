---
section: Fixed
commits:
  - fix(tools): forward viewport changes to headless mini-games
---
**Headless mini-game tests can resize the game canvas.** The browser host forwards viewport changes to the game so resize and orientation checks exercise the runtime's canvas sizing.
