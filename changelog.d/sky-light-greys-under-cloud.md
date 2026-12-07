---
section: Fixed
commits:
  - "fix(weather): an ambient light loses its colour as the sky clouds over"
---
**Rain no longer turns a scene blue.** The weather dims the sun to a few percent under rain and leaves the scene to its sky light, which kept the colour it was given for a clear day: with a blue one, hills, sand and hull all went blue. An ambient light now keeps as much of its colour as the sky is clear and goes to its own grey as `overcast` rises (85% of the way under a wholly clouded sky), at the same brightness; the weather's `sky` scale is still what dims it.
