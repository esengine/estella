---
section: Added
commits:
  - feat(tools): run render verification in headless Chromium
---
**Engine render checks can run in headless Chromium.** `verify:render --headless` runs the same scene checks used by CI. `--screenshots <directory>` saves each rendered frame as a PNG for comparison.
