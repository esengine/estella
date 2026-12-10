---
section: Fixed
commits:
  - fix(render): preserve motion trails at large world coordinates
---
**Motion trails follow their objects at large world coordinates.** The trail retains small movements while recording its world-space history, and its live tip uses the same local offset as the moving object.
