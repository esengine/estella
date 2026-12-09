---
section: Fixed
commits:
  - fix(terrain): publish complete planet page cuts
---
**Planet terrain stays joined while detail pages load.** The renderer shows a complete set of available ground tiles while it loads finer detail, preventing gaps when one side of a tile boundary finishes loading first.
