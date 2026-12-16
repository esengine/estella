---
section: Added
commits:
  - "feat(modeling): sculpt flattens toward a plane and pinches toward a line, mirrors each stroke across x, and carries what lies on the worked surface along with it"
  - "feat(model): the model tool tells of sculpt's flatten and pinch brushes, mirror and carry"
---
**Sculpt can cut planes and sharpen ridges, on both sides at once.** The `sculpt` step has two more brushes: `flatten`
brings a surface toward one plane, full over its inner half, so two side by side leave the turn between two planes that
reads as bone (a temple beside a forehead, the side of a jaw); `pinch` gathers the surface beside a line toward it,
sharpening a ridge a `press` raised. `mirror: "x"` makes each stroke off the middle again on the other side, and `carry`
names faces that lie on the worked surface without being worked (brows, lids, lips), which then move with it instead of
sinking into it or floating off it.
