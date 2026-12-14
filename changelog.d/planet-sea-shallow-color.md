---
section: Added
commits:
  - "feat(terrain): a planet's sea takes a colour of its own over a shallow bottom - Planet.seaShallowColor, worked out from the sea colour as before while its alpha is 0"
---
**A planet's sea has a colour for its shallows.** `Planet.seaShallowColor` is the colour the water takes over a shallow bottom, where it is clear: a dark sea can turn turquoise at the shore. Its alpha at 0 (the default) keeps the shallows worked out from the sea colour, as they were, so a planet that does not set it is drawn as before. It colours the planet's lakes too.
