---
section: Fixed
commits:
  - fix(render): align ground blend and soft particles with scene depth
---
**Ground Blend and soft particles now fade correctly at the edge of the screen.** Both effects read the depth of the same pixel, so nearby sky or geometry no longer changes how they meet the surface directly behind them.
