---
section: Fixed
commits:
  - fix(texture): preserve numeric PNG channels on packaged targets
---
**Data PNGs keep their numeric channels when loaded in packaged games.** Terrain horizon maps and other supported Data PNGs preserve RGB samples even where the alpha channel is zero, so mini-game builds keep the same terrain lighting as the editor.
