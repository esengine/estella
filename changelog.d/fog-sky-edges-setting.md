---
section: Added
commits:
  - "perf(postfx): at Low the height fog fogs a pixel at a silhouette against the sky once, for the part that covers more of it - a quality setting, fogSkyEdges - and the composite no longer spills on a Mali-G51: Rose Abbey 259 -> 191 ms a frame"
---
**Quality settings > Sky has Fog at sky edges, off at Low, and height fog costs a small phone GPU much less without it.** A pixel where an object's edge only partly covers the sky holds two things at different distances; with the switch on, height fog fogs each, and off it fogs only the one that covers more of the pixel. Fogging both doubled the fog's per-pixel program, which on a Mali-G51 phone ran out of registers for every pixel of the screen. With it off at Low, the Rose Abbey example draws a frame in 191 ms instead of 259 ms there, with the picture unchanged to the eye. Medium and High keep both layers.
