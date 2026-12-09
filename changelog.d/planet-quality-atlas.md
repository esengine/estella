---
section: Fixed
commits:
  - fix(terrain): keep planet terrain visible during quality changes
---
**Planet terrain stays visible when quality changes resize its texture atlas.** The renderer fills the new atlas with coarse ground before switching to it, then streams fine detail using the new quality settings.
