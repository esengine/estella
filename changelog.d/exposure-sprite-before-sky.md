---
section: Fixed
commits:
  - fix(render): retain translucent coverage when excluding sky from exposure
---
**Auto exposure keeps translucent foreground in the meter when sky weight is reduced.** Before sky composition, bright sprites over clear depth could disappear from the measurement and leave the rest of the scene too bright. They now contribute according to their visible coverage.
