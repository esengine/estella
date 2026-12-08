---
section: Fixed
commits:
  - fix(render): keep subpixel sunsets visible at the horizon
---
**The visible part of a small sun survives sunset at low render resolutions.** Sky Atmosphere integrates the solar disc within each pixel and clips the covered rays against the planet before applying atmospheric transmission.
