---
section: Added
commits:
  - "feat(rain): the ground gets wet and dries over time, its puddles in the low places"
---
**Rain wets the ground over time and it dries in patches.** The ground used to follow the Rain effect's Wetness and Puddles the frame they changed. Now a map of the ground around the camera keeps how wet each place has got. When a shower starts, the drops spot the ground and the spots run together. When it stops, the ground dries in patches. Puddles fill only while it rains and last longest in the low places. Ground that a parked car kept dry is still dry when the car drives off. Puddles are placed by the ground's height measured from above, so they stay put as the camera moves. The reflections effect reads the same map, so the same places shine. New Rain parameters set the pace: Soak Time (20 s), Dry Time (90 s), Puddle Fill Time (60 s) and Puddle Dry Time (240 s). A scene still opens as wet as its weather says. The map costs about 0.03 ms a frame.
