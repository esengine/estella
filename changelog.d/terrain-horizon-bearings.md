---
section: Fixed
commits:
  - fix(terrain): interpolate the horizon between adjacent bearings
---
**Low sunlight follows the baked terrain horizon in its own direction.** The terrain interpolates between the two bearings closest to the sun. A ridge in a neighbouring direction no longer casts a shadow over an open bearing, and its shadow returns as the sun moves toward it.
