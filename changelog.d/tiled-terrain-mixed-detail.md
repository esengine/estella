---
section: Fixed
commits:
  - fix(terrain): share smooth heights across detailed tile levels
---
**Smooth tiled terrain joins cleanly where detailed levels meet.** Adjacent pages use the same height interpolation even when one page samples the tiles less often than their native spacing.
