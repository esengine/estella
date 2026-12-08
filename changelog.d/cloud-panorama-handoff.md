---
section: Fixed
commits:
  - fix(render): keep skies visible while cloud panoramas become ready
---
**Cloud panoramas take over without a black sky frame.** The cloud pass continues to draw while the panorama fills and switches to reading it using the same shader.
