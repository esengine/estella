---
section: Fixed
commits:
  - fix(profiler): enable GPU timing on Android GLES
---
**Android builds using GLES can report GPU pass timings.** The profiler uses the device's elapsed-time queries when supported and reads results without waiting for the GPU.
