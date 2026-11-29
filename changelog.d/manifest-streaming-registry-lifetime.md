---
section: Fixed
commits:
  - fix(world): restore retained manifest cells after registry replacement
---
**Manifest streaming rebuilds cells and distant proxies after a registry replacement.** When the same manifest remains active, cells inside the keep band return in the new world, and pending work from the old population leaves the new residency state alone.
