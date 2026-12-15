---
section: Fixed
commits:
  - fix(render): preserve logarithmic scene depth during precipitation
---
**Rain and snow no longer make distant surfaces disappear or flicker in cameras with a wide depth range.** Rain streaks, snowflakes and splashes now support logarithmic depth. Setting a layer's width or brightness to zero skips its draw while rain can still feed ripples and splashes.
