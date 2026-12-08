---
section: Fixed
commits:
  - fix(render): report what is holding startup warm-up
---
**Report what is still being prepared when shader warm-up times out.** Web games and playables identify unfinished scene work and any programs still compiling. Hosts without background compilation can also wait for procedural scenery when they request warm-up.
