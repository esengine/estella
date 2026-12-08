---
section: Fixed
commits:
  - fix(render): integrate direct sunlight inside upper clouds
---
**High clouds retain a thin lit edge at twilight without turning the whole sky bright.** Realtime skies, baked skies, and reflected skylight now use the direction of the sun to calculate how much cloud lies along its path. The vertical integration preserves that edge at low cloud sampling settings.
