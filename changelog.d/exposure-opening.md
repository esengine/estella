---
section: Fixed
commits:
  - fix(render): a view opens on its settled exposure - auto exposure metered the first frames while shaders still compiled and no sky lit the scene, and was let down from that over seconds, so a first Play opened washed out
---
**A game with Auto Exposure no longer opens washed out.** The first frames of a view are drawn while its shaders compile and before its sky lights it; Auto Exposure metered that dark picture, then took several seconds to come down, so the first Play of a scene was up to a third brighter than it should be and did not look like the second. Until the picture has been whole for a few frames the exposure is now the one just metered, and from then on it adapts at its own speed as before.
