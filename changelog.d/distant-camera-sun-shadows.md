---
section: Fixed
commits:
  - fix(render): keep sun shadows with distant camera far planes
---
**Sun shadows remain visible with very distant camera far planes.** Shadow cascades fit the visible scene and shadow reach before deriving the distant corners of their coverage.
