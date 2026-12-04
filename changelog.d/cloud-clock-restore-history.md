---
section: Fixed
commits:
  - fix(render): refresh cloud history after restoring the sky clock
---

**Restored cloud positions appear on the first frame.** Restoring or seeking the cloud clock refreshes realtime cloud, baked panorama and cloud-shaft history. Restarting the weather system clears the previous run's wind.
