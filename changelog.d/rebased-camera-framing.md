---
section: Fixed
commits:
  - fix(camera): preserve framing offsets in large worlds
---
**Position Composer and Group Framing keep their subjects in frame far from the origin.** Their target and camera calculations preserve local offsets inside distant hierarchies, so the composer follows the rendered subject and group framing keeps distinct members in the shot.
