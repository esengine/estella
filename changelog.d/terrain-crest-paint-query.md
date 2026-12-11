---
section: Fixed
commits:
  - fix(terrain): use page slopes for heightfield paint queries
---
**Snowy heightfield ridges report the same terrain layer that the renderer paints.** World generation and physical material lookup now use the height and slope rule shared by terrain pages.
