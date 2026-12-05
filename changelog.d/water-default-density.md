---
section: Changed
commits:
  - "feat(water): default the water to clear coastal sea, 0.6 a metre"
---
**Water no longer looks like a swimming pool by default.** The Water material's Density defaults to 0.6 a metre instead of 0.12, and so does a Water Body's own Underwater Density: ten metres of water now keep about 7% of red, 58% of green and 74% of blue, so a bed 20 m down is hardly seen and the sea turns from turquoise over the shallows to deep blue away from them. At 0.12 a sea floor 20 m down showed through almost as clearly as from the beach, which no sea does. Water whose material or body sets its own density is unchanged; set 0.12 again for a clear lagoon.
