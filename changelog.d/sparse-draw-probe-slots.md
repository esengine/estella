---
section: Fixed
commits:
  - perf(render): allocate probe slots only for lit draws
---
**Probe lighting follows the instances that use it.** Draws without probe lighting share the zero block, and batches with a mix of lit and unlit instances respect the probe buffer limit.
