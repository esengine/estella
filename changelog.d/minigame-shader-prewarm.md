---
section: Fixed
commits:
  - fix(minigame): honour the packaged shader prewarm option
---
**Mini-games honour the shader prewarm setting.** When background compilation and prewarming are enabled, WeChat and Douyin builds prepare the first scene's shaders before dismissing the host's loading indicator. The project's timeout still bounds the warm-up.
