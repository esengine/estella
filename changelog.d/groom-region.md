---
section: Added
commits:
  - "feat(groom): a grown group can keep to a region of the scalp, so locks that frame a face grow only along the front of the temples"
  - "feat(groom): groom_write tells of a group's region: locks that frame a face grow only along the front of the temples"
---
**Hair can grow from one part of the scalp.** A grow group takes `region: { azimuth: [from, to], band }`: it grows only
where the azimuth from the forehead lies between `from` and `to` degrees, on both sides alike, and no more than `band`
degrees above the hairline. A few clumped locks with `{ azimuth: [20, 70], band: 18 }`, parted in the middle, fall beside
the cheeks and frame a face, where a group grown over the whole head and combed forward would cover it.
