---
section: Changed
commits:
  - "perf(particle): noise on CPU particles costs about half - the gradients at the points of its grid are kept instead of worked out with a sine and a cosine at every sample, and the flow is the same to the bit"
---
**Particle noise costs about half on the CPU.** An emitter with `noiseStrength` worked out sixteen directions with a sine and a cosine for each particle and octave, nearly all of them the ones its neighbours had just used. They are now kept, and the motion is exactly what it was. In the Third Person 3D example the particle update goes from about 42 to 25 microseconds a frame on a desktop CPU; the noise alone is two to three times as fast.
