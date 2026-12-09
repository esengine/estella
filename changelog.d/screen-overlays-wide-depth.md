---
section: Fixed
commits:
  - fix(render): preserve precise depth with color-only screen overlays
  - fix(viewport): declare when gizmos need scene depth
---
**Color-only screen overlays preserve distant scenery.** A HUD or editor guide that does not need the output surface's depth can keep logarithmic depth active for an independent wide perspective view. Depth-tested gizmos retain access to the scene's depth.
