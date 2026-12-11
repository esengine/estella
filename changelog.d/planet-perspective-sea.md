---
section: Fixed
commits:
  - fix(terrain): keep shallow water visible in oblique planet views
---
**Shallow planet seas follow the camera's view.** The finer part of the sea surface now follows the perspective camera's centre ray, keeping water above shallow terrain when the camera looks across the coast.
