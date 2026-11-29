---
section: Fixed
commits:
  - fix(render): apply composite batching settings on the next scan
---
**Composite batching applies settings edits while parts are stationary.** Changing the chunk size or instancing threshold takes effect on the next scan. Setting the chunk size back to zero recalculates the automatic size.
