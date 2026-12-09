---
section: Fixed
commits:
  - fix(render): retain precise camera depth without post effects
---
**Wide perspective cameras keep distant geometry visible with post-processing disabled.** Independent screen cameras retain the scene capture required for logarithmic depth, even when no effect needs it.
