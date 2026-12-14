---
section: Fixed
commits:
  - fix(foliage): keep scene preparation active for queued plant parts
---
**Scene warm-up now tracks queued plant parts.** When a streaming chunk finishes before its trees are drawn, shader warm-up and on-demand rendering keep advancing the scene until the growth queue drains.
