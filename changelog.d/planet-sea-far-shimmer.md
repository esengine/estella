---
section: Fixed
commits:
  - "fix(terrain): a planet's sea seen from high up no longer shimmers in moire - its waves and ripples fade before they reach a pixel's size, as the sun's sharp glint folds a pattern near that size into rings well before the pattern itself aliases"
---
**A planet's sea no longer shimmers in moire when seen from high up.** From a few hundred metres up, the waves and ripples on a planet's sea and lakes were nearly as fine as a pixel but still drawn, and the sun's sharp glint on them folded into rings and stripes that crawled as the camera moved (a crater lake seen from 1.5 km showed fingerprint rings). They now fade out sooner, so a far sea and its lakes stay calm and keep their colour. Up close the sea looks as before.
