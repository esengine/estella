---
section: Fixed
commits:
  - fix(worldgen): release old chunks across unfinished rules changes
---
**Generated scenery clears when its generator is removed during a rules load.** Old chunks stay visible while replacement rules are loading, then outdated chunks are released when the new plan takes over or the load fails.
