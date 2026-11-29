---
section: Fixed
commits:
  - fix(prefab): preserve instance roots and resolve removal aliases
---
**Prefab subtree removals preserve the scene instance root.** A stray removal of the root keeps its scene ID and attachments. A nested slot name and its full root address both remove the same mounted subtree.
