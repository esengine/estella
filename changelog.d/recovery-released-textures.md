---
section: Fixed
commits:
  - "fix(assets): a texture let go of while a lost device was being recovered is forgone without a warning - a meadow made its grass grids again when its ground came back, and every old grid, released after the recovery had read what it owed, was reported as content nobody could refill, hundreds of lines a loss"
---
**No more floods of "has no provider to refill it" after a lost GPU device.** Textures released while the device was being
recovered, such as the grids of grass cells grown again, are let go quietly instead of reported one by one.
