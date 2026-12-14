---
section: Added
commits:
  - feat(gameplay): share stamina eligibility with HUD controls
---
**HUD controls can preview whether an action can use stamina.** Call `canSpendStamina(pool)` before showing a control. It follows the same rule as a 2D dash or a 3D controller action without spending stamina or delaying recovery. Any positive remainder allows one more action. Pass `null` for a character without a stamina bar.
