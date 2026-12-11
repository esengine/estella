---
section: Fixed
commits:
  - fix(terrain): prepare planetary seas independently
---
**Planetary seas load independently.** A delayed sea no longer holds up the other planets, shader warm-up tracks pending seas, and seas with the same mesh resolution share the geometry.
