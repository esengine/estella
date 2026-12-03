---
section: Fixed
commits:
  - fix(render): retain height fog glow without volumetric sunlight
---
**Height Fog keeps its sun glow when volumetric sunlight is unavailable.** The Volumetric Light setting no longer dims the glow when using a manual sun, when the scene has no shining directional light, or when the volumetric range ends before the fog starts.
