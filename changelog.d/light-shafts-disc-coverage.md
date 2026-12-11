---
section: Fixed
commits:
  - fix(render): stabilize light shafts when a ridge crosses the sun
---
**Light shafts fade smoothly as a ridge crosses the sun.** The effect averages the visible area of a solar disc that spans several pixels, so a subpixel shift of its centre causes a small change in brightness.
