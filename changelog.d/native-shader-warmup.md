---
section: Fixed
commits:
  - fix(native): honour shader warm-up before showing the first scene
---
**Native exports honour the shader warm-up setting.** The startup screen covers warm-up frames while the first scene prepares its shaders and visible baked terrain. Render on demand also sees the native renderer's pending shader count.
