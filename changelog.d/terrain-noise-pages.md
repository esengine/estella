---
section: Fixed
commits:
  - fix(terrain): draw newly covered ground and stream noise detail on workers
---
**Terrain fills gaps as soon as neighbouring pages reach the atlas.** The first view could show the background for a frame even when the missing ground was ready. Infinite terrain using the built-in noise provider now builds coarse coverage locally and streams finer pages on available workers, including in WeChat mini games. Ground queries and rendering keep the same heights and layer weights when the terrain is away from the world origin.
