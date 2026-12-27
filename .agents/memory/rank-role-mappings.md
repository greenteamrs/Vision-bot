---
name: Rank role mappings
description: How configured ranks map to required Discord roles and how the Users list checks them.
---

Each Discord role selected for a configured rank is required. A member matches only when they hold every selected role for their current configured WOM rank.

**Why:** The user explicitly chose “Require every mapped role” when asked how multiple mapped roles should be evaluated.

**How to apply:** Compare Discord role IDs with the current WOM rank's configured role IDs. Report missing role names separately from ranks with no role mapping or unavailable Discord member data.
