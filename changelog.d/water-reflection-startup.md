---
section: Changed
commits:
  - perf(render): share the water reflection trace across both sides
---
**Water uses one screen-space reflection trace for views from above and below.** This reduces duplicated shader code during WebGL2 compilation.
