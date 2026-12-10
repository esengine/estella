---
section: Fixed
commits:
  - fix(render): draw particle bursts on demand
---
**Particle bursts animate and clear after expiry with Render on Demand enabled.** The particle simulation requests frames for births and motion, including the frame where the last particle disappears.
