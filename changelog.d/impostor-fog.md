---
section: Fixed
commits:
  - fix(render): preserve opaque impostor depth and silhouette in fog
---
**Distant opaque objects stay in the fog when switching to an impostor.** The visible part of the card now writes depth at the card surface. Empty corners leave the scenery behind them visible, and filtering against transparent pixels no longer darkens the outline. Translucent impostors keep blending without writing depth.
