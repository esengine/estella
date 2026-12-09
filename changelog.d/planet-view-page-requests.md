---
section: Fixed
commits:
  - fix(planet): keep new ground pages moving after camera jumps
---
**Planet detail can load after a camera jump while requests from the old view are still pending.** Planet and terrain share the same bounded reserve, and planetary paint changes invalidate older page requests without releasing their budget slots prematurely.
