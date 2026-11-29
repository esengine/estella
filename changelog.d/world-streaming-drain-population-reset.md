---
section: Fixed
commits:
  - fix(world): release streaming drains when their population is reset
---
**A world manifest can finish clearing after its registry population is reset.** Streaming stops waiting for operations from the previous population when the registry disconnects or an update observes an in-place reset. Operations in the current population still settle before its manifest is replaced.
