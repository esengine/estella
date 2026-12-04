---
section: Fixed
commits:
  - fix(render): isolate auto exposure spot metering
---
**Auto Exposure spot metering excludes bright areas outside the spot.** The measurement samples the selected circle directly, so a small spot can keep a dark subject readable against a bright background.
