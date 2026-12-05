---
section: Added
commits:
  - "feat(water): leave the foam of a broken crest behind it"
---
**A crest that breaks white leaves a trail of foam behind it.** Whitecaps used to vanish the moment a crest ran past. Now the foam around the camera keeps what each breaking crest leaves; it drifts with the current and fades by half every 2.5 s, so a rough sea is streaked with the white water of crests that broke a moment ago. The Water material's new Whitecap Trail (0–20, default 1) sets how much foam a crest leaves; 0 turns the trail off. It needs `waterWavelets` (the High quality level).
