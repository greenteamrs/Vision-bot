---
name: DropTracker API keys
description: The group export key does not work on the v2 data API
---

As of 2026-12-28, the DropTracker key configured for the bot works on the group export endpoints but gets 401 on `api.droptracker.io/v2/...`. The v2 API needs a separate `dtk_` key, requested by a group admin (API access tab) and approved by DropTracker staff. Plugin `last_seen` is only available through v2.

**Why:** a v2-based setup check passed mocked tests, was deployed, and then could not authenticate, which broke the member sync.

**How to apply:** verify any new DropTracker endpoint with the real key before deploying. The members page on the website needs an admin sign-in, so its Active/Inactive rule has not been confirmed.

The user approved: confirm by roster membership unless a separate v2 key (`DROPTRACKER_V2_API_KEY`) is configured.

The site's inactive members show "no settings reported yet" (reported by the user, 2026-12-28). The v2 `plugin_config` section is documented as null until the plugin (6.0.16+) has sent settings, so it likely drives that badge. Checked 2026-12-28 with a real v2 key: the field returns data for some members and null for others. Match with the site badges not yet confirmed by the user.
