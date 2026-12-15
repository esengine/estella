---
section: Fixed
commits:
  - "fix(render): GPU particles come back from a lost device where they were - each emitter's state is copied to the CPU when it settles and every second while it moves, and written back into the rebuilt buffer, where it came back empty"
---
**GPU particles survive a lost graphics device.** Their state lived only on the GPU, so after the browser or a phone took
the device away every GPU emitter came back empty and started over. The engine now keeps a copy of each emitter's
particles (when it settles, and about once a second while it runs, within 32 MiB for all of them) and writes it back when
the device returns: the effect carries on from at most a second earlier, on WebGL and WebGPU alike.
