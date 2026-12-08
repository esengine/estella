---
section: Fixed
commits:
  - fix(render): keep twilight on clouds above the planet shadow
---
**High clouds can catch sunset after the sun has dropped out of view.** Sky Atmosphere keeps the two decks' direct light separate in live clouds, baked clouds and sky lighting, so a shadowed lower deck can sit under sunlit upper clouds.
