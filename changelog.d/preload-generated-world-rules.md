---
section: Fixed
commits:
  - fix(worldgen): prepare world rules before the first frame
---
**Generated vegetation no longer waits for the first frame to start reading its rules.** Scenes prepare file-backed world rules alongside their other assets, so expensive initial rendering cannot delay the rule load until it times out.
