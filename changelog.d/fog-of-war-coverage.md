---
section: Fixed
commits:
  - fix(render): respect sprite coverage in 2D fog of war before sky composition
---
**2D fog of war respects sprite transparency before the sky is drawn.** The unexplored tint no longer fills gaps or overwhelms translucent sprites. Place the effect after the sky to cover the whole frame.
