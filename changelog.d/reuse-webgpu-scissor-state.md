---
section: Changed
commits:
  - perf(render): skip repeated WebGPU scissor commands
---
**WebGPU reuses a render pass's current scissor rectangle for consecutive draws.** Clipped sprite groups avoid submitting the same rectangle to the encoder on every draw.
