---
section: Fixed
commits:
  - fix(render): preserve source colour in lens flare highlights
---
**Lens flare keeps the colour of its highlights.** The threshold keeps the highlight's brightness and applies one gain to its colour, so warm light no longer turns red as it fades into the flare.
