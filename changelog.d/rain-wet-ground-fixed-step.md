---
section: Fixed
commits:
  - "fix(rain): advance wet ground on a fixed time step"
---
**Wet ground dries at the same rate across frame rates.** Rain and puddle simulation use fixed time steps, so rendering more frames no longer changes the rate at which the ground dries.
