---
section: Fixed
commits:
  - fix(render): skip native WebGPU presentation on idle ticks
---
**Native WebGPU on-demand rendering can rest between draws without swapchain validation errors.** The host keeps the last presented image on idle ticks and presents again when rendering acquires a new surface image.
