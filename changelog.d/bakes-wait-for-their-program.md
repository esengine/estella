---
section: Fixed
commits:
  - fix(render): clouds, still skies and impostors are not taken as made while their shaders compile
---
**A scene opening while shaders compile no longer takes unfinished bakes as finished.** An impostor's pictures were kept after two frames whatever had been drawn, so one set up during a compile stayed blank or flat for the rest of the run; baked clouds and still skies were read from their panorama before any of it was drawn.
