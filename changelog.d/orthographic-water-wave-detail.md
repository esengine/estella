---
section: Fixed
commits:
  - fix(render): filter orthographic waves by pixel footprint
---
**Orthographic water keeps its wave detail when a scene changes elevation.** Water surfaces and distant oceans use the projected pixel footprint to filter small waves, so moving a camera and its water together does not flatten the highlights.
