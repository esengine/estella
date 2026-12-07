---
section: Fixed
commits:
  - "fix(render): a soft 3D shadow too narrow for its map is one smooth edge, not grain, stairs and bright specks"
---

**A sun's shadow near what casts it is a clean edge.** A light with a size (a sun has one by default, half a degree) drew every
shadow through the soft path, and where the caster was close the penumbra came out narrower than a texel of the shadow map: a
handful of taps turned at random inside that texel, each wholly lit or wholly not. The edge was grain on a coarse map and the
map's stairs on a fine one, and a caster one texel wide (a twig, a leaf stalk) was missed at some pixels and found at their
neighbours, which left bright specks in its shadow. Such a shadow is now drawn as the one smooth edge a light with no size
gets, from the nine texels round the point; those nine are also what looks for a blocker close by, in place of five taps that
stepped over thin casters. A narrow penumbra costs four reads of the shadow map fewer than it did (25, from 29), and any
other pixel a soft shadow is looked up for four more (25 where it is lit, from 21). Penumbrae wider than two and a half texels
are drawn as before.
