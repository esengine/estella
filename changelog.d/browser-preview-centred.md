---
section: Fixed
commits:
  - fix(editor): the browser preview is the shape the editor shows, centred
  - fix(export): a web game draws at its canvas's own box
---
**The browser preview shows the game the shape the editor does, centred in the window.** It filled the whole browser window, so a game that sat centred in the Game view or the standalone play window came out a different shape in the browser: more of the level at the sides, the HUD in the margins. The preview now takes the Game view's target screen, or the design resolution with Free Aspect, and centres a canvas of that shape; Scan Preview on a phone still fills the screen. An exported web game also sized its drawing buffer from the window rather than from its canvas, so a page that gave the canvas any other box (this preview, a site embedding the game in a column) drew it stretched; it now draws at the canvas's own box.
