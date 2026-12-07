---
section: Added
commits:
  - feat(terrain): a virtual texture can keep to where its pages are sharp - u_surfaceSharp draws the ground live wherever a page would be spread over more pixels than it has texels
---
**A terrain's virtual texture can be held to where its pages are sharp.** With Virtual Texture on, the first levels drawn from pages cover more pixels than a page has texels, so the middle distance read softer than the layers do (13 to 19% less fine detail in the Terrain & Water example at 1080p). Terrain Layers has a new `u_surfaceSharp`: the fewest texels of its page a pixel may be given and still be drawn from it. At 0.7 the ground that would be blurred is shaded live and the loss falls to 3 to 12%, at the price of about half the time the virtual texture saved (0.7 ms of the ground's pass instead of 1.5 to 2). It is 0 by default: a terrain with Virtual Texture on draws as it did.
