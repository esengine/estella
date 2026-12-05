---
section: Changed
commits:
  - "perf(ssr): trace reflection rays through a depth pyramid"
---
**Screen-space reflections find their hits through a depth pyramid, and rough surfaces reflect as far as polished ones.** Reflection rays now cross the screen through a pyramid of the nearest depth in each cell (Hi-Z), six levels down to a 64th of the screen. Over empty screen a ray skips a whole cell at a time, and it looks closer only where something could be in front of it, so each hit is found to the pixel rather than to the nearest step. A rough surface's rays now reach as far as a polished one's at no extra cost, where before they stopped at 30% of Max Distance. On an RTX 3060 at 4K the effect went from 13.5 ms to 11.9 ms in a rain-soaked street, and the trace pass alone from 8.1 ms to 6.2 ms. The SSR steps quality setting (`ssrSteps`) now caps the pyramid cells a ray visits: 32, 64 and 96 at the low, medium and high levels. The SSR refinement setting (`ssrRefine`) is removed, since a hit no longer needs refining; a project that set it keeps working, and the value is ignored.
