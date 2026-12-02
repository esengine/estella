---
section: Fixed
commits:
  - fix(render): filter auto-exposure measurements by valid sample count
---
**Auto Exposure meters scenes with sparse lighting more accurately.** Filtering across dark, excluded areas keeps the brightness of nearby measured pixels intact, including on the 8-bit fallback.
