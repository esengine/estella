---
section: Fixed
commits:
  - "fix(render): keep large world coordinates exact on Metal"
---
**Water, fog, sky and wet ground are no longer coarse or misplaced far from the world origin on Macs and iPhones.**
Under WebGPU on Metal, the compiler regrouped coordinate sums and lost the fine part: ripples and foam turned into
blocks, and the planet horizon and fog line moved.
