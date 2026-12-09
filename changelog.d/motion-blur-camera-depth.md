---
section: Fixed
commits:
  - fix(render): preserve scene depth with motion blur
---
**Motion blur keeps logarithmic depth available in wide perspective views.** The effect still blurs moving objects without blurring nearer stationary occluders, while distant terrain and water keep their depth precision.
