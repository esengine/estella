---
section: Fixed
commits:
  - "fix(land): applying a land again keeps what the scene changed of what the last apply made - it rebuilt the land's subtree from its source, so a meadow tuned in the scene (shorter, thinner, a palette of its own) went back to the land's numbers"
---
**Applying a land again keeps your scene edits.** `terrain_apply` rebuilds the land's ground, water, plants and stands; a
field you changed in the scene since the last apply (a Foliage's blade height, say), a field the land never sets (its palette)
and a component you added now stay, and the reply lists the edits it kept. What you left alone still follows the land's source.
