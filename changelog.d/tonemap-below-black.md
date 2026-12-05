---
section: Fixed
commits:
  - fix(render): keep below-black HDR values dark in tone mapping
---
**ACES and PBR Neutral tone mapping keep below-black HDR values from turning into bright or tinted pixels.** This also applies to the explicit ACES Tonemap effect.
