---
section: Fixed
commits:
  - fix(water): preserve local water body placement after rebasing
---
**Water zones and bodies retain their placement at large world coordinates.** Parent-relative offsets survive when building the water field, so narrow lakes, underwater effects and terrain modifiers use the intended coordinates.
