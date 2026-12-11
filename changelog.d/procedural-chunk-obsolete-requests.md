---
section: Fixed
commits:
  - fix(streaming): restart chunks without waiting for obsolete requests
---
**Updated procedural chunks can appear while an older request is still pending.** The last published chunk stays visible until its replacement is ready, and late answers made from outdated inputs are discarded.
