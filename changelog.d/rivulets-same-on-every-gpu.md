---
section: Fixed
commits:
  - fix(render): rain runs down the same columns of a wall on every GPU - the columns were picked by the sine of a number in the thousands, which software and Apple GPUs round differently, so a wall streamed in other places there; an integer hash of the column is the same on all of them
---
**Rain runs down the same streaks of a wall on every GPU.** Which columns of a wall carried a rivulet was picked by a sine hash of numbers in the thousands, where GPUs round the sine differently, so the same wall streamed in other places on a software renderer or an Apple GPU. The columns are now picked by an integer hash, the same bits everywhere.
