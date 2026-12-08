---
section: Fixed
commits:
  - "fix(water): a breaker's water goes to its curl no faster than the lip goes over, so a wave beginning to break shows no underside"
---
**A wave just starting to break no longer shows flat blue shards near the camera.** The water ahead of the crest was carried
all the way onto the hollow breaker profile once the lip was a quarter over, which turned triangles of the water mesh inside
out. It now moves there gradually, reaching the full shape as the lip does.
