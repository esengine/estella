---
section: Fixed
commits:
  - fix(render): preserve sky coverage through color grading
---
**A bright sky can stay out of the exposure meter after grading.** Color Grade and Highlight Compression preserve the separate sky and surface at antialiased edges and partially covered pixels, so the selected Sky Weight still controls how much of the sky the meter reads.
