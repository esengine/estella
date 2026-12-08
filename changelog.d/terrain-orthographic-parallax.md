---
section: Fixed
commits:
  - fix(terrain): render layer relief in orthographic views
---
**Angled orthographic cameras show terrain layer relief.** The effect follows the parallel view rays and fades as its offset becomes smaller than a pixel. Baked surface pages give way to the live layers where that relief needs to show.
