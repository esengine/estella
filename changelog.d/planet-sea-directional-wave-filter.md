---
section: Fixed
commits:
  - fix(render): filter planet seas in each wave direction
---
**Planet Sea keeps visible wave detail near the horizon.** Each wave fades according to how far a pixel crosses its crests, including the bends in the wave pattern. Grazing views keep the waves they can resolve while filtering out finer ones.
