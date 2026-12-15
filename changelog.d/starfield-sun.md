---
section: Fixed
commits:
  - fix(render): keep starfield density zero and resolve small sun edges
---
**Starfield now removes every star at zero density while keeping the sun visible.** Small sun discs retain their soft edges when zooming in, and orthographic cameras avoid a zero-width filter.
