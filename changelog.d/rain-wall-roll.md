---
section: Fixed
commits:
  - fix(render): filter rain across wall rivulets as the camera rolls
---
**Rain trails on angled walls keep a consistent width and contrast as the camera rolls.** The rain shader now measures the pixel span across each stream using both screen directions.
