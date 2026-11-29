---
section: Fixed
commits:
  - fix(editor): preserve prefab attachment ownership when copying entities
---
**Copies preserve scene-owned attachments to linked prefabs.** Duplicating a host or one of its scene-owned attachments keeps an unavailable member's address for recovery. Pasting to an explicit target uses that target's placement, even when its entity ID matches the original host.
