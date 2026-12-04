---
section: Fixed
commits:
  - fix(terrain): preserve terrain pages when a tile cannot load
---
**Tiled terrain stays visible when an individual height image cannot load.** The affected area uses the terrain overview while available tiles keep their detail. Height queries still report unavailable samples, and a small tile cache keeps the detail a page needs until the page is built.
