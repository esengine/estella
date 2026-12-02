---
section: Added
commits:
  - "feat(postprocess): temporal upscaling for a picture drawn smaller than it is shown"
---
**A quality level that draws below the screen's size can make the picture whole again with a temporal pass instead of a plain stretch.** The new `tsr` effect works like `taa`, with more shift positions per cycle and a history the size of the output, so the detail each shifted frame uncovers is kept: on the Terrain & Water example at half the render scale it comes about 0.2 closer to the supersampled picture than TAA plus the stretch, still and panning. Effects before it run at the drawn size and so cost less; effects after it run at the output's size. A level that uses temporal anti-aliasing and may draw below the output's size puts `tsr` where it would have put `taa`; at a scale of 1 it is TAA. It runs on WebGL2 and WebGPU alike (a fragment pass, no compute). Its history range and sharpness are settable per effect.
