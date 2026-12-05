---
section: Added
commits:
  - "feat(rain): standing water runs downhill"
  - "fix(rain): run standing water at its Runoff Speed"
---
**Rain water runs downhill.** The puddles the rain leaves used to stay where noise and the shape of the ground put them. Now the map of the ground around the camera keeps how deep the water stands, and each frame water flows from every place to its lower neighbours. Rain runs off slopes and gathers on the ground below, and a hollow fills from everything around it. The Rain effect's new Runoff Speed (default 0.5 m/s) sets how fast; 0 leaves water where it fell. The reflections effect reads the same water, so the pools that fill are the ones that shine. Rain that comes back after the ground has dried out now finds it dry and spots it again, rather than wetting it all at once.
