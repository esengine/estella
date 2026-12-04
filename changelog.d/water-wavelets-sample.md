---
section: Added
commits:
  - "feat(water): Waters.sample rides what stands in the water"
---
**`Waters.sample` rides what stands in the water: a floating body behind a breakwater lies still, and one in front of a cliff rides the taller sea.** Where the water's wavelet grid is on (High), the zone's settled grid is read back from the GPU once it has settled, and `Waters.sample` adds the height and slope it makes to the summed waves, with the same arithmetic the water is drawn with. It reads the settled grid, not the one about the eye, so the answer is the same on every machine whatever the camera; before the zone has settled, and on a device that cannot read a target back, it is the summed waves alone. Behind a 4 m breakwater it stands within 4% of the open sea's swell of the drawn surface (WebGL2 and WebGPU).
