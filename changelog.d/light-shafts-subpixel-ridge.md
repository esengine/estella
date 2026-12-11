---
section: Fixed
commits:
  - fix(render): stop subpixel sun shafts leaking through ridge edges
---
**Sun shafts stay dim when a small solar disc barely peeks over a ridge.** The source pass weights the covered portion of each screen pixel, so adjacent sky does not brighten a hidden part of the disc.
