---
section: Fixed
commits:
  - fix(water): use receiver depth for foam and shore fade
---
**Shallow water keeps its foam and shore transparency from low viewing angles.** Water uses the position of the visible bed to measure depth for shore foam and edge fade, keeping these effects tied to the shallow shelf.
