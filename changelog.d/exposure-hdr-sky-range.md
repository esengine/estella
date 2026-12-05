---
section: Fixed
commits:
  - fix(render): meter the full HDR luminance range in auto exposure
---
**Auto Exposure accounts for very bright skies and highlights.** The meter retains the brightness of HDR scene colours throughout its reduction, so the exposure no longer depends on how those highlights fall into the metering grid.
