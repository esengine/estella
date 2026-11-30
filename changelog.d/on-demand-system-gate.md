---
section: Fixed
commits:
  - fix(app): a system installed on first use does not take the asking plugin's gate
---
**Foliage, terrain collision and other chunked content no longer stop building when a gated plugin asks for it first.**
`chunksOf` called inside the build of a plugin with `activeWhen` gave the stepping system that plugin's gate, so in a scene
without its components nothing more was built and nothing was logged. The chunk, job, plant growth and plant interaction
systems now belong to the app whoever asks first.
