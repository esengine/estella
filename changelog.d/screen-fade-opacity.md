---
section: Fixed
commits:
  - fix(ui): compare screen fades by their visible opacity
---
**A transparent screen fade no longer hides a visible transition.** When several fades overlap, the engine now compares their opacity after applying each colour's alpha.
