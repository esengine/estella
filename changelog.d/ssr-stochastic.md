---
section: Changed
commits:
  - "feat(ssr): trace glossy reflections from each surface's lobe, then resolve and accumulate them"
---
**Glossy reflections blur the way the surface's roughness says, and screen-space reflections cost less.** The reflections effect now follows Stochastic Screen-Space Reflections, the method Frostbite, Unreal and HDRP use. Each pixel traces one ray at half resolution, drawn from its surface's GGX lobe and new each frame. The rays of neighbouring pixels on the same surface are then shared, and the frames before are blended in. A glossy floor near the edge of an object now takes in what lies beside it, as a real glossy surface does, instead of a fixed blur of what the mirror ray met. Polished surfaces and puddles still reflect along the mirror direction exactly. Surfaces rougher than 0.5 reflect the environment without tracing a ray. On an RTX 3060 at 4K the effect went from 17.7 ms to 13.5 ms in a rain-soaked street. A new quality setting, SSR resolution (`ssrResolution`), sets the size the rays are traced at. A glossy reflection is noisy for its first frames after a cut and settles within about half a second.
