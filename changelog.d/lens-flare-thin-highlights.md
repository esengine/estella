---
section: Fixed
commits:
  - fix(render): preserve thin highlights in lens flares
---
**Small bright sources keep their lens flare.** The camera applies the flare threshold to the original pixels before averaging them into the smaller reflection texture. Thin lights can contribute even when their neighbours are dark, including in viewports with odd pixel dimensions.
