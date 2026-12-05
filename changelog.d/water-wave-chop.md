---
section: Added
commits:
  - "feat(water): chop the waves toward their crests and break them white where they fold"
---
**Waves have sharp crests and break white in a rough sea.** A Water Zone's new Wave Chop (0–3, default 1) moves the water sideways toward each crest, as a Gerstner wave's water moves, so crests come out sharper and troughs wider instead of every wave being a smooth hump. Where crests meet hard enough the surface is squeezed toward a fold, and the Water material's Whitecaps and Whitecap Squeeze turn it white through the foam's bubbles: a gentle swell stays clean, a wind sea a few metres high breaks white along its crests. `Waters.sample` reads the waves where the water at a point rested before the chop moved it, so what floats rides the surface that is drawn; `waveChopAt`, `waveRestOf` and `chopSlope` give the same arithmetic to code of your own. Set Wave Chop to 0 for the old smooth swell. On an RTX 3060 at 4K the water's pass costs about 0.2 ms more (6.50 to 6.72 ms in a rocky-coast scene, WebGPU).
