---
section: Fixed
commits:
  - fix(minigame): remove obsolete open data bundles on re-export
---
**Re-exporting a mini-game removes deleted open data code.** When the project removes its open data context, the next export clears the previously generated script from the output directory.
