---
section: Fixed
commits:
  - fix(render): align mesh picking with rebased positions
---
**Mesh selection follows the visible model in large worlds.** Ray picks, marquee selection and mesh bounds retain the small local offsets of parented models when render-origin rebasing is enabled.
