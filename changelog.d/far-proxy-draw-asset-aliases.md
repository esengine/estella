---
section: Fixed
commits:
  - fix(editor): group HLOD draws by asset identity
  - fix(world): group far proxy draws by asset identity
---
**Far proxies group equivalent material and texture references across previews and exports.** Paths and UUIDs that name one asset share a draw where the render settings match. Distinct indexed assets still draw separately.
