---
section: Fixed
commits:
  - "fix(render): WebGL takes OES_draw_buffers_indexed again after a lost context - the extension object kept on the context stopped working, so the surface pass wrote its albedo into the picture and every effect reading the G-buffer drew a flat, unlit frame after a recovery"
---
**A WebGL scene with an outline, screen-space reflections, SSGI or contact shadows comes back lit after the GPU is lost.**
The engine kept the browser's `OES_draw_buffers_indexed` extension object from before the loss; on the restored context it
did nothing, so the pass that records surfaces for those effects wrote its albedo over the picture and the scene came back
flat and unlit until reload. The extension is asked for again on the restored context.
