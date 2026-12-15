---
section: Changed
commits:
  - perf(render): skip constant key bytes when sorting large draw lists
---
**Large transparent scenes spend less CPU time sorting draws as the camera moves.** The renderer now sorts compact indices and skips parts of the key that are identical across the list. Draws with equal keys retain submission order, including overlapping sprites and UI masks.
