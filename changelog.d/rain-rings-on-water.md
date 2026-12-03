---
section: Fixed
commits:
  - "fix(render): rain throws no splashes unless the effect sizes them"
  - "fix(water): rain rings in a ripple grid of their own near the eye, a rougher surface past it"
  - "fix(water): the rain's ripples share the zone's ripple texture, so the caustics keep theirs"
---
**Rain on water rings near the camera, and throws no flat white splashes.** The Water shader drew each drop's ring as a slope of its own, a centimetre-wide crest a quarter metre across at most; from a few metres away they blurred into an even grain over the whole surface, and the splashes the rain threw up lay on the water as flat white dots. Now the drops landing near the camera go into a ripple grid of their own (1.6 cm cells, 512 along a side at High: 8 m), stepped by the same wave equation as a zone's ripples, so each drop opens rings that spread, fade and run through one another; where a pixel is wider than a few of its cells the rain makes the water rougher instead. The grid costs about 0.05 ms a frame (RTX 3060, 1280 × 720). Splashes are off unless the rain effect's Splash Size is above 0.
