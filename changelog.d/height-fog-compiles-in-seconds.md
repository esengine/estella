---
section: Fixed
commits:
  - "perf(render): the height fog's program holds its sun march once, and compiles in seconds on Direct3D"
---
**Height fog no longer holds a scene's first frame for half a minute on Windows.** The fog's composite program called the march that walks the sun through the haze from two places, and a compiler that inlines every call (Direct3D's, which is what a browser on Windows compiles through) was given the whole march twice: a 30 KB program took 20 to 40 seconds, longer than the water's 110 KB one. The two askers now share one call; what is drawn is the same.
