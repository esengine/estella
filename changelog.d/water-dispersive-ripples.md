---
section: Changed
commits:
  - "feat(water): ripples that run at the speeds water gives each length"
---
**Ripples now spread the way they do on water: as a train of rings, the short ones out in front.** The ripple grids (the zone's and the rain's) are stepped on the GPU with water's dispersion, omega² = g·k + σ/ρ·k³, through a convolution kernel fitted to the grid, so a drop opens several rings rather than one that keeps its shape, and a band along the window's edge lets waves out instead of reflecting them. `rippleSpeed` and the rain's Ring Speed now set the pace of a wave eight cells long, every other length scaled with it. Lengths of about 8 to 16 cells run within 10% of water's speed; longer ones run slow. `RippleField` on the CPU steps the same way and is what the GPU passes are checked against.
