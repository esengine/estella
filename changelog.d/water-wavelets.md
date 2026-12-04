---
section: Added
commits:
  - "feat(water): waves near the eye meet what stands in the water"
---
**Waves near the eye meet what stands in the water: a breakwater casts a shadow, a cliff gives the swell back, a beach takes it.** At quality levels with `waterWavelets` on (High), each summed wave keeps an amplitude per place and heading on a grid about the eye, stepped on the GPU after Jeschke et al.'s *Water Surface Wavelets*: amplitudes move at the wave's group speed, land of any kind takes them, a shore mirrors them back as much as it is steep, and they spread across the crests as diffraction does. The water is drawn with the difference this makes, so open water is exactly as before; behind a 4 m breakwater the surface moves about a quarter as much as beside it (WebGL2 and WebGPU). About 0.5 ms of GPU a frame on an RTX 3060. Over shoaling ground the swell slows, turns toward the shore and stands taller, and its crests are held to 0.78 of the depth: on a beach, 1 m deep, 80 m waves stand 1.31 times as tall as at the zone's 20 m edge, linear theory 1.28 (WebGL2 and WebGPU). Not yet: `Waters.sample` of the difference.
