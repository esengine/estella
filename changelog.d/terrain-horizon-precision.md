---
section: Fixed
commits:
  - fix(terrain): bound rounding error in packed horizon shadows
---
**Low sunlight from the north-east now casts smoother terrain shadows.** Land baking shares rounding error across the eight horizon directions so the reconstructed direction stays within one byte level of its rounded height. This keeps the existing map format. Re-bake existing lands to update their horizon and occlusion maps.
