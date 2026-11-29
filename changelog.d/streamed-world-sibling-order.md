---
section: Fixed
commits:
  - fix(world): preserve saved sibling order when partitioning scenes
---
**Streamed worlds keep saved sibling order in Play and exports.** Cell and persistent scene documents retain the order of valid child links and append unlisted children in scene row order.
