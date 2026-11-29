---
section: Fixed
commits:
  - fix(scene): report missing entries in entity reference lists
---
**Scene and prefab validation identifies missing joints and other list references by index.** The warnings point to the exact slot without changing the authored list. They recognize composed prefab addresses and entity IDs supplied by a streamed scene's host.
