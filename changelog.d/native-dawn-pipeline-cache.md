---
section: Changed
commits:
  - perf(native): cache compiled Dawn pipelines between launches
---
**Native games reuse compiled graphics pipelines on subsequent launches.** The Dawn backend keeps a bounded cache in the game's cache directory, reducing repeated compilation when loading the same scene.
