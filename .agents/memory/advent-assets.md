---
name: Advent calendar assets
description: User-defined calendar image stages, external-host storage constraints, and safe image decoding.
---

Support 25 daily complete calendar pictures uploaded together and assigned individually to days. Keep a fully closed picture as an optional extra slot, not a requirement. Each daily picture shows the cumulative opened doors. The generated calendar remains acceptable for missing stages.

**Why:** the user initially requested closed and daily-opened versions, then clarified they have 25 pictures and want to upload them together and choose which belongs to each day.

**How to apply:** select the exact day's picture, never the closest earlier uploaded stage. Preserve custom pictures when resetting test progress.

Advent scoring is one point per approved daily challenge, out of 25. Pending and rejected pictures earn no points. Tied scores share a place, and each next distinct score gets the next consecutive place (dense ranking).

**Why:** the user clarified that places should continue consecutively after ties (for example, 2, 2, 3), rather than skipping a place.

**How to apply:** count unique approved days per member within the current run, not raw submissions. Compute ranks by distinct score tiers, without changing stored submissions or scores.

Use one shared editable announcement template across all 25 daily challenges, with `{day}`, `{challenge}`, `{closes}`, and `{duration}` placeholders. Keep the one-time closing announcement separate.

**Why:** the user asked to stop editing the announcement separately for each day and use one message with variables.

**How to apply:** validate the rendered template against every daily challenge before saving; edits affect future posts only.

Post the calendar picture first as a normal image attachment, then the advent challenge text separately. Do not put the picture inside a Discord embed.

**Why:** the user requested a larger picture outside an embed, then changed the posting order to picture first and challenge text second.

**How to apply:** preserve that ordering for daily and closing announcements. Discord controls preview scaling; keep the original picture available to open.

Keep uploaded JPGs as JPGs without converting them to PNG or unnecessarily resizing/re-encoding them.

**Why:** the user approved preserving JPG files after a 2.1 MB JPG failed because forced PNG conversion expanded it past the 10 MB limit.

**How to apply:** retain the original JPEG bytes and format through storage, previews, downloads and Discord delivery; validate the image and keep upload limits in place.

Keep durable image storage compatible with the bot's Render hosting and existing MongoDB authentication/storage. The chosen file-storage approach is GridFS rather than ephemeral service disk or a Replit-only storage sidecar.

**Why:** the bot does not run inside Replit in production; new upload functionality must not require replacing the existing database or login system.

**How to apply:** preserve this hosting constraint when extending uploads or introducing live calendars; explicitly plan any storage migration rather than assuming a Replit runtime.

When converting the configured test calendar to live, carry settings and uploaded pictures only. Permanently remove all test submissions at the scheduled live start, keep already-posted Discord messages, and start the live scoreboard empty. The first picture uses the admin-selected UTC date and time; later daily posts run at 00:00 UTC.

**Why:** the user approved this exact live-conversion behavior.

**How to apply:** do not purge submissions when a schedule is created or canceled. Perform the deletion only when conversion begins, and never delete announcement messages or calendar assets as part of promotion.

During a running live calendar, staff may edit challenge text and separate broadcast/submission channels without changing the live run ID or clearing submissions. Broadcast changes apply to future posts; submission changes apply immediately; already-sent posts stay in their original channel. Announcements must identify the submission channel. Live image uploads and other calendar settings remain locked.

**Why:** the user wants to correct live challenge titles and use distinct challenge-broadcast and picture-submission channels while preserving the current scoreboard.

**How to apply:** keep existing live submissions and approved scores intact when editing these fields; do not use the test reset or conversion cleanup paths.

Do not decode untrusted uploads through the native image renderer.

**Why:** a malformed PNG caused a native segmentation fault, not a catchable JavaScript exception, during validation tests.

**How to apply:** bound file size and header dimensions before using a JavaScript image decoder. Use PNG checksum checks and explicit JPEG resolution/memory limits. Reserve the native renderer for trusted programmatically generated calendars.
