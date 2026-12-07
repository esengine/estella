---
section: Added
commits:
  - feat(terrain): a terrain's layers can stand in relief at your feet - u_layerRelief reads each layer where the eye's line meets its height
---
**The layers of a terrain can stand in relief near the eye.** A terrain layer carries a height (the blue of its mask) that only decided which layer shows at a seam: close to, stones and ruts were a picture on a plane. Terrain Layers has a new `u_layerRelief`, the depth of the relief as a share of a layer's repeat. Above 0, ground that faces up within a dozen repeats of the eye is read where the eye's line meets each layer's height, so what stands up hides what lies behind it, on slopes as on level ground and with the layers' hex tiling as without. It costs six reads of a layer's mask a pixel there: 1.7 ms more of the ground's pass looking down at sand at 1080p. It is 0 by default: a terrain draws as it did.
