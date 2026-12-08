# Changelog

All notable changes to the White-Label CMS are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2026-12-08] v1.94.0 — Optional server-side page content

### Added
- Optional server-side page content. When the `SSR_SECTIONS` setting is switched on, the homepage and standard pages include their real content in the page source, for crawlers that do not run JavaScript. It is off by default, so nothing changes until it is enabled.
- Deploy template: non-canonical hosts (admin and staging) send a noindex header.

### Changed
- Section and page API routes read through one shared reader. No behaviour change.

---

## [2026-12-08] v1.93.2 — Sitemap, page titles and SEO score fixes

### Fixed
- The sitemap now lists the coverage, network status and policies pages while they are switched on.
- Page-not-found pages now send search engines a single noindex signal. Before, they sent two conflicting ones.
- The real company name is in the page HTML from the first response, not a placeholder.
- The gallery page has a full title and a canonical address.
- The SEO score no longer gives image-alt credit to pages with no images. Scores may drop slightly.
- The homepage canonical address is built without a double slash.

---

## [2026-12-08] v1.93.1 — Search engine indexing fixes

### Fixed
- Admin pages and internal test pages can no longer be indexed by search engines.
- Unknown page addresses now return a proper 404 (page not found). Before, a made-up address answered as if it were a normal page.
- The homepage title and description shown in search results can now be set from the Landing Page SEO fields.

---

## [2026-12-08] v1.93.0 — Public status page shows active incidents only

### Changed
- The public status page now shows only what is active: current outages, and maintenance that is planned or under way. An outage or maintenance is gone from the page, and from every public answer (including its photos), the moment it is resolved or completed. There is no Resolved tab by default. This is the new default for every site.

### Added
- Navbar settings, Network Status Indicator: a switch "Show past incidents on the public status page". Switched on, the Resolved tab and resolved incidents come back exactly as before.
- The existing days setting (1 to 30) controls how far back clients can see while the switch is on. Its saved value is kept while the switch is off.

### Notes
- The admin status page and Update history are unchanged: staff always see everything.
- After the switch is changed, visitors see it within about a minute (the status answer is cached for 30 seconds).

---

## [2026-12-08] v1.92.0 — Package features limited to what the cards show

### Added
- Package editor (Networks & Packages): the first Special feature is the card banner; up to 3 other features are allowed. A counter and help text explain the limit, and the add button stops at it.
- The package save routes reject a list with more than 3 card features. A package that is already over the limit can still be saved as long as the edit does not add more.

---

## [2026-12-07] v1.91.0 — Photos on the public status page

### Added
- Visitors now see the photos staff added to a status message: a row of small thumbnails under the message, in current incidents, maintenance and resolved history.
- Pressing a thumbnail opens the photo in a viewer on the same page: Previous and Next through that message's photos, a "Photo 2 of 4" counter and Close. The arrow keys, Escape, a swipe on a touch screen and a click outside the photo work too. Focus goes back to the thumbnail when the viewer closes, and the page behind does not scroll while it is open.
- If a photo was removed after the page loaded, or cannot be loaded, its thumbnail disappears quietly and is tried once more half a minute later; in the viewer it reads "This photo could not be loaded."

### Notes
- A status page without photos renders exactly the markup it did before (guarded by a golden test).
- The website notice bar and the navbar status button stay text only.
- No server, API or database change.

## [2026-12-07] v1.90.0 — Add photos to status notices from the admin

### Added
- Staff can add photos when posting a network status notice, adding an update, or correcting a message: a "Photos (optional)" box with "Choose files" and drag and drop. JPG, PNG or WebP, up to 8 MB each, up to 4 per message.
- Each photo uploads as soon as it is chosen, one at a time, with its own progress bar, a Retry button when an upload fails and a Remove button. The message cannot be posted while a photo is still uploading, and the page says so.
- Every refusal is explained in plain words with what to do next: wrong file type, too large, unreadable photo, too many uploads, daily limit, server out of space, session expired, connection lost or offline.
- When correcting a message, the photos it already has are listed and can be removed, and new ones can be added.
- In the admin, photos on a posted message show as small thumbnails under it; pressing one opens the full photo in a new tab.

### Notes
- Posting, updating or correcting a message without touching photos sends exactly the same request as before.
- No server, API or database change. Visitors do not see photos yet: the public status page gets its thumbnails and viewer in a later release.
- A closing ("resolved") message cannot carry photos.

---

## [2026-12-07] v1.89.0 — Admin Network Status page in three tabs

### Changed
- The admin Network Status page is reorganised into three tabs, so it no longer grows into one endless page: **New notice** (the same form), **Active** (one compact line per open notice, latest update first, with search and filters; pressing a line opens its thread and actions in place) and **Resolved & history** (every notice that has ended, with its timeline, Reopen and Delete).
- The selected tab is kept in the address (`?tab=new`, `?tab=history`), so a reload or a shared link opens the same tab.
- Threads in the admin now read newest first, with the original post last, the same as the public status page. On the Active tab older messages fold away behind "Show N earlier updates".
- Reopen and Delete for a resolved notice moved from the old "Resolved" list to the notice's timeline on the Resolved & history tab.

### Notes
- Every action works as before: post, add an update, correct a message, change maintenance times, mark resolved (with the closing message), reopen and delete. Telegram posting and the public status page are unchanged.
- The standalone Update history page (everything ever posted, open and removed notices included) is still there, linked from the Resolved & history tab.
- No database change. The history API gains one optional read-only filter (`ended=1`); without it, its answers are unchanged.

---

## [2026-12-04] v1.88.0 — Groundwork for photos on status posts

### Added
- The server can now store photos for network status posts and updates (JPG, PNG or WebP, up to 8 MB each, up to 4 per message). Photos are converted to WebP, their location data and other metadata are removed, and they are kept on the data volume, outside the public folder.
- A photo is public only while it is on a message visitors can see. It stops being served the moment the message or its notice is removed.
- Photos that are uploaded but never posted are cleaned up automatically after 24 hours.

### Notes
- Backend only. Nothing looks different on the status page or in the admin yet: the screens for adding and showing photos come in a later release.
- Photo uploads stay switched off until `ADMIN_ALLOWED_ORIGINS` is set to the addresses the admin is used from. Without it, uploads are refused and everything else works as before.
- Existing status posts, the public status page, the notice bar, Telegram and history are unchanged.
- Adds one database table (`status_notice_media`). Back up `data/notice-media` together with the database.

---

## [2026-12-04] v1.87.2 — Status page: newest update first, counts for all services

### Fixed
- On the public status page, each incident lists its newest update first (the "Resolved" message when it is closed), with older updates under it and the first post last. The same number of messages shows as before; "Show N earlier updates" now sits under them and opens the older ones below.
- The Outages, Maintenance and Resolved counts at the top of the status page always show the totals for all services. Picking a service only narrows the list underneath.

### Notes
- The admin page, Telegram messages, the website notice bar and the public API are unchanged.

---

## [2026-12-04] v1.87.1 — Safer uploads

### Fixed
- Uploaded files are checked by their content, not by the name or type the browser sends, and are stored under an extension the server chooses. A file whose content does not match an accepted image, video or PDF is refused.
- Uploaded files are served with safer headers. File types that are not a known image, video or PDF download instead of opening in the browser.
- Template import converts SVG images to WebP, the same as other imported images.
- Backup restore refuses entries that point outside the uploads folder, and skips file types that are never shown as content.
- Upload errors say what went wrong. The logo and favicon pickers in Site Settings show the reason instead of only "Upload failed".
- MOV video is refused with the message "MOV video isn't supported. Export it as MP4."
- An upload that is cut off or fails part-way no longer leaves a partial file behind, and a form sent without a file gets an answer straight away.

### Notes
- Existing images, videos and PDFs keep their addresses and display as before.
- SVG images uploaded through the media library are still converted to WebP as before.
- MP4 files from phones and cameras that use a vendor-specific format label are recognised.

---

## [2026-12-04] v1.87.0 — Area badges and maintenance window on status cards

### Added
- Public status page: the places an incident affects now show as badges at the top right of its card. Fibre areas are filled, wireless towers are outlined, and a free-text area shows in full. The first three show; "+N more" opens the rest.
- Maintenance cards show a prominent window band: the date, the start and end times, how long the work lasts, and a live countdown ("Starts in…", then "Ends in…" with a progress bar). Work that runs past its planned end reads "Past planned end time". Completed maintenance keeps the band without the countdown.

### Changed
- A card with area badges is titled by service and type, for example "Fibre outage" or "Planned maintenance", because the place is in the badges. The list of places under the messages is gone.
- On a maintenance card with a window band, the line under the title reads the phase and the services, for example "Scheduled • Fibre".

### Notes
- Cards with no places and no maintenance window look exactly as in v1.86.0. The website notice bar, Telegram and the admin pages are not changed.

---

## [2026-12-04] v1.86.0 — Grouped short interruptions and site timezone

### Added
- Public status page, Resolved tab: an option to group short interruptions into one row per service and day. An automatically detected incident shorter than the limit (under 2, 5, 10 or 15 minutes) counts as short; visitors can open the row to see each time. Updates written by staff are never grouped. Off by default.
- New site timezone setting: decides which day a status update is listed under, what counts as "Today" and "Yesterday", and what a month covers in Update history. The default is UTC. Automatically detected incidents keep the date sent by the status feed, so choose the timezone the feed uses.
- Both settings are in Admin, Content, Navbar, in the Network Status Indicator card.

### Changed
- One shared timezone helper (`lib/timezone.ts`) is now used by the status history and the Telegram plugin, in place of separate copies.

### Notes
- Nothing changes until the settings are changed: with grouping off and the timezone on UTC, the Resolved tab is exactly as in v1.85.0.

---

## [2026-12-04] v1.85.0 — Status update history

### Added
- Admin, Update history: a new page listing every network status update ever posted, newest first and grouped by day, 20 a page. Search looks in the area, places, services and every message. Filters: month, category and service.
- Removed notices stay listed there, marked "Removed". Each update opens a read-only timeline of its messages; edited messages show their latest wording.
- Public status page: the Resolved tab is now paged and grouped by day, 10 a page, and can be narrowed to one service.
- New setting for how long visitors see resolved notices: 1 to 30 days, default 30. It applies to the Resolved tab and to the resolved items of the live status answer. Staff always see everything in Update history.

### Changed
- Database migration: adds a search text column and indexes to the status notice tables. Older notices are made searchable the first time someone searches.

### Notes
- Days are grouped in UTC for now. They will follow the site's time zone once the time zone setting lands.

---

## [2026-12-04] v1.84.1 — Room for the website notice bar

### Fixed
- While the website notice bar is showing it pushes the navbar down, but pages only reserved room for the navbar itself, so the top of each section was hidden behind it. `--navbar-height` now means "space to reserve at the top" (navbar plus notice bar), so sections, policies, content pages and the calculator all clear it. Sections keep their fixed height; free-layout sections re-fit slightly smaller while the bar shows and return to normal when it is dismissed.
- The navbar goes opaque at the right scroll position when the notice bar is showing.
- Navbar call-to-action: a link to a home-page section (`#section`) did nothing on other pages. It now opens the home page at that section, and is still a real link (open in new tab works).

---

## [2026-12-03] v1.84.0 — Status notices move to the database

### Changed
- Network status notices are stored in PostgreSQL (`status_notices`, `status_notice_entries`) instead of `data/status-notices.json`. The existing file is imported once on first start and left in place, read-only. Until the import has succeeded the site keeps reading the file, so a failed import can never show "no outages".
- The public status page, website notice bar, admin list and Telegram bot behave as before.
- Deleting a notice hides it but keeps the record. The 200-notice limit now only limits what is listed; nothing is removed.
- Each notice and update records who posted it (admin user or Telegram chat).
- Ended incidents from the upstream monitoring feed are kept from now on (`status_feed_incidents`).
- A last-good copy of the notices is kept on disk so the site shows correct notices if it restarts while the database is unreachable.
- Staff save-failure message is now "The updates could not be saved just now. Nothing was changed."

### Added
- `scripts/status-notices-export.sql`: writes the notices back out in the old file format, for rolling back to an earlier version.

---

## [2026-12-03] v1.83.1 — Navbar section links and phone product backgrounds

### Fixed
- Navbar: links that scroll to a section of the home page did nothing on any other page (status, coverage, policies, CMS pages). They now open the home page and scroll to that section.
- Flexible sections: a background image supplied by a template (for example a product type's Background Image on a pricing block) now applies on desktop only. On tablet and phone the section keeps its own background, so desktop artwork no longer lands behind content on small screens.

---

## [2026-12-03] v1.83.0 — Incident update threads

### Added
- Status page: a staff-written incident now shows its first message at the top and every later message underneath on a timeline, each with an UPDATE badge and its time. The closing message has a RESOLVED badge.
- The card header shows how many updates there are and when the incident was opened.
- Long incidents stay short: the two newest updates show (one on resolved incidents) with "Show N earlier updates" for the rest. An opened incident stays open when the page refreshes.
- Admin, Network Status Updates: the same layout, with every message shown and its Edit link. "Add follow-up" is now "Add update" and opens a box inside the incident, so it is clear the update is added to that incident and does not create a new post.
- Telegram bot: the newest message of an incident is labelled UPDATE; the first message is shown as "Opened" with its time.

### Removed
- Status page: the "View coverage map" link under an incident's places is gone. The list of affected fibre areas, wireless towers and other areas still shows.

### Unchanged
- Incidents reported only by monitoring look the same as before. Nothing about how notices are stored or sent to browsers has changed.

---

## [2026-12-03] v1.82.1 — Telegram bot connection fix

### Fixed
- Telegram status bot: messages no longer fail after the connection has been idle. A request that gets no answer because the connection was dropped is sent once more; a request that timed out is not repeated.
- When Telegram still cannot be reached, the server log now gets one short line naming the step that failed. It never contains the bot token.

---

## [2026-12-03] v1.82.0 — Telegram status bot plugin

### Added
- New optional plugin, "Telegram Status Bot" (off by default). Switch it on in the Plugin Manager, then press "Set up" on its card.
- Setup wizard (super administrators only): create a bot with BotFather, connect it, link your Telegram account with a one-time 8-digit code, send a test message.
- In Telegram, linked people can see open notices, add an update, mark a notice resolved or maintenance completed, change a maintenance end time, and post a new issue step by step. Every step has Back and Cancel.
- When posting a new issue from Telegram: if Fibre is chosen the bot lists the fibre areas on the coverage map as tick buttons (8 per page, up to 20), and the towers when Wireless is chosen. "Other area (optional)" stays for a place that is not on the map. If the coverage map cannot be read, the bot asks for the area as typed text instead.
- Status panel after setup: connection health, linked people (up to 10) with Remove, link another person, test message, timezone, replace token, disconnect.

### Security
- The bot token and webhook secret are stored encrypted and are never shown again or sent to a browser. Saving is refused if the server has no encryption key.
- Only linked private chats can read or change anything. Everyone else, and every group chat, gets one short refusal.
- Every change made from Telegram is recorded in the audit log with the Telegram account that made it.

### Notes
- The bot uses the same rules and the same save functions as the Network Status Updates admin screen (now shared in `lib/status-notices-actions.ts`).
- With the plugin switched off the bot does nothing, even if Telegram keeps calling.
- No database schema change.

---

## [2026-12-03] v1.81.0 — Area picker for status updates

### Added
- Content > Network Status Updates > Post an update: when Fibre is ticked, "Fibre areas affected" lists the fibre areas on the coverage map (grouped by provider); when Wireless is ticked, "Wireless towers affected" lists the towers. Both are searchable multi-selects, up to 20 each. The free-text field stays as "Other area (optional)" for a place that is not on the coverage map yet.
- The status page shows the chosen places under the update (Fibre areas, Wireless towers, Other). With more than three places the title shortens to "First, Second and N more". "View coverage map" shows when the Coverage Map feature is switched on.
- The website notice line and the admin list use the same places.

### Notes
- The lists come straight from the coverage map (active fibre regions and active towers on an active map). Names are saved with the update, so renaming or removing a place later does not change updates already posted.
- Updates posted before this version are unchanged. No database change.

---

## [2026-12-03] v1.80.2 — Status page tabs on phones

### Fixed
- Network status page: on phones the three tabs (Outages, Maintenance, Resolved) ran into each other. Below 520px each tab now shows its label above its count, so all three fit side by side.

---

## [2026-12-03] v1.80.1 — Status page navbar fix

### Fixed
- Network status page: the incident panel was a `<section>` element, so the site-wide full-screen section rule (100vh + scroll snap) applied to it and pulled the page up behind the navbar on load and on every scroll. It is now a plain block; the page starts below the navbar and scrolls normally.

---

## [2026-12-03] v1.80.0 — Website notices

### Added
- Content > Navbar: new "Website Notices" card. Shows a notice on every public page while a staff-written outage or maintenance update is open. Three switches, all off by default: Outages, Maintenance in progress, Maintenance coming up (from 3 days before the start).
- Two styles: a slim bar fixed to the top of the screen, or a popup in the bottom corner. With several notices at once it shows one combined notice ("2 network notices"). "View details" opens the status page.
- A visitor who dismisses a notice does not see it again unless a new update is posted on it.

### Notes
- Notices only show while the network status feature is switched on. With everything off nothing is rendered and no extra request is made.
- The notice floats over the page: page layout and section heights do not change. While the bar is showing, the navbar sits directly below it.
- Information updates and incidents that only exist in the monitoring feed never show as a notice.

---

## [2026-12-03] v1.79.0 — Status page redesign and staff updates

### Added
- The status page at `/network-status` has a new layout: a hero in the site's brand colour, three tabs (Outages, Maintenance, Resolved) with counts, a Service filter, and a card per incident. Times written by staff show in the visitor's own time zone.
- Content > Network Status Updates: staff (Editor and above) can post updates for visitors. Each update has a category (Outage, Maintenance or Information), a type, the services affected, an optional area and a message, and can have follow-ups. An open outage update replaces the automatic card for the same service.
- Maintenance updates have a planned start and optional end. They are cleared with "Mark maintenance completed", which adds a closing message. Maintenance past its planned end shows as Overdue in the admin until it is cleared or its times are changed; if nobody clears it within 24 hours of the planned end, visitors see it as completed.
- Content > Navbar > Network Status Indicator: new "Extra services" field for services that are not in the monitoring feed.

### Notes
- Updates are stored in `data/status-notices.json` (newest 200 updates, 30 follow-ups each). No database change.
- Visitors never receive who posted an update, device counts or the feed address.

---

## [2026-12-03] v1.78.0 — Network status button in navbar

### Added
- Content > Navbar: optional "Network Status Indicator" (off by default). Shows a status button as the last item in the navbar, in one of three styles, coloured and marked by the current state. It opens the site's own status page at `/network-status`, which lists services, current incidents and past incidents and refreshes every 30 seconds.
- The status is read by the server from a feed address set in the same card. Only a Super Admin can change that address. Visitors only receive service names, states and times; device counts and the feed address are never passed on. If the feed cannot be read, the button and page show "Status unavailable".

### Notes
- With the switch off nothing changes: no button, no status requests, and `/network-status` is a 404. A page with the slug `network-status` would be hidden by the new route.

---

## [2026-12-01] v1.77.1 — Email settings restricted to Super Admin

### Fixed
- Only a Super Admin can save Email & SMTP settings or send a test email. Other roles see the tab read-only with a notice.

---

## [2026-12-01] v1.77.0 — Emailed-code hardening, uploads path check, optional code requirement for all forms

### Added
- Settings > Email & SMTP: optional site-wide switch "Require emailed code on all forms" (off by default). When on, the form submit route refuses submissions without a verified emailed code, the keypad check is not offered, and forms without an email field cannot submit.

### Fixed
- Emailed verification codes are generated securely, stored hashed, and stop working after five wrong attempts.
- Uploaded-file addresses that point outside the uploads folder are rejected.
- The public site settings response no longer includes Google credential fields.

### Notes
- Adds two columns to the emailed-code table (`attempts`, `proofUsedAt`), applied by the database sync at container start. Confirm that step succeeded after updating; codes emailed before the update must be requested again.

---

## [2026-11-27] v1.76.0 — Hero light slides and tabs, contact section design settings, coverage lead form

### Added
- Hero Carousel: light slides (dark navbar and controls), a per-slide facts row, and slide tabs with a progress line.
- Contact section (CTA, Contact Form style): optional Design tab for card, colours, fonts, contact tiles, form panel, fields and button.
- Contact section: eyebrow, heading accent line, contact details, form hint, button text and half-width fields are editable.
- Animated backgrounds: Fibre network and Signal mast line-art presets.

### Fixed
- Coverage map: the Get connected form shows errors beside the button, requires name, email and phone, and is rate-limited.
- Reloading a page after using a section link now starts at the top instead of jumping to that section.
- Section template links to a home-page section scroll within the landing-page preview.
- Saving the contact section no longer removes its phone, email and address.
- Form Inbox CSV export neutralises spreadsheet formulas in headers and cells.
- Pricing cards no longer show one card per page after the section remounts.
- Email logo is sharp in mail clients.

### Notes
- Contact-form CTA and cta-footer sections now carry their section id as a DOM id. A Section Into (triangle) overlay or motion elements saved on such a section attach where they previously could not; check for these before updating a site.

---

## [2026-09-14] v1.74.1 — Pricing card unit positioning + mobile sidebar fixes

### Fixed
- **Pricing cards: the "Mbps"/"Minutes" unit no longer jumps position depending on digit count** — the Down/Up speed value's unit used to be typed straight into the admin form field ("10 Mbps") and printed inline with default CSS wrapping, so whether the unit landed beside the number or wrapped onto its own line depended on the value's rendered width at a given card size. The pricing template (`CmsTemplate` "card_1", resolved live by `templateId` — not a Volt design, and not the section's own saved snapshot; see `docs/main-cms-sync-prompt.md` #196 for the full render-path writeup) now strips the value to its leading numeric run and always renders a fixed "Mbps Download"/"Mbps Upload" caption on the line below, independent of the typed value. Voice's equivalent caption corrected from "Airtime" to "Minutes". `VoltSlotRenderer.tsx` got the same defensive fix for any Volt-based card binding a speed slot. Networks admin form's Down/Up (and Voice Minutes Bundle) fields now hint at bare numbers instead of a value+unit placeholder, so new packages don't reintroduce the pattern.
- **Mobile admin sidebar drawer was completely unusable** — the backdrop overlay that dims the page behind the drawer had a higher `z-index` than the drawer itself, so it painted on top and intercepted every tap meant for the nav links underneath. Backdrop now correctly renders behind the drawer.

---

## [2026-09-11] v1.74.0 — Independent per-breakpoint layouts for Flexible sections

### Added
- **Flexible Designer: independent Desktop/Tablet/Mobile layouts** for free-canvas sections — the Tablet/Mobile preview toggle used to be a pure visual shrink or reflow of the Desktop layout, with zero real per-breakpoint authoring; it now switches between fully separate, independently editable canvases (own blocks, own canvas size, own content-height mode) — "a new section per screen size," per the explicit design decision. First-time switch to an uncustomized breakpoint seeds it as a duplicate of Desktop rather than starting blank. Existing sections are completely unaffected until a breakpoint is explicitly customized — zero migration, no schema change.
- Built and verified via a 9-task written plan with independent code review at every step; the final whole-branch review caught and a dedicated fix pass resolved 4 data-loss bugs in the save/reload/undo round-trip before any of it reached production (none of which were ever live) — see `docs/main-cms-sync-prompt.md` #194 for the full incident/fix history if picking this up later.

### Known limitations (by design, documented, tracked as follow-ups)
- Content Height Mode (single/multi/dynamic) and the multi-mode Screen Limit are still shared across all three breakpoints — saved/rendered correctly per-breakpoint if set, but the Designer's own controls can't author them differently per breakpoint yet.
- A section with an empty Desktop layout shows nothing at any screen size, even when Tablet or Mobile have content.
- Undo can, in a narrow case (undoing immediately after switching screens mid-edit), affect the wrong breakpoint's layout — not persisted to the database until Save is pressed.

---

## [2026-09-11] v1.73.0 — Flexible Designer/live-render unification + media library fix

### Added
- **Flexible Designer: shared rendering-rules module** (`public/flexible-render-rules.js`) — one pure-function source of truth for heading/paragraph/button sub-element style and free-canvas position, called by both the Designer canvas (`flexible-designer.html`) and the live React renderer (`FlexibleSectionRenderer.tsx`), replacing two independently hand-maintained copies of the same logic that had drifted apart (see Fixed, below)
- **Flexible Designer: "Repeat per section" background option** for Multi/Dynamic free-canvas sections — new toggle in the section editor's Background tab tiles the background image once per 100vh section instead of stretching one image across the whole multi-section design; default off, existing sections unaffected. Layer geometry computed once in `flexible-render-rules.js`'s `computeMultiBgLayers()`, shared by the Designer canvas preview and the live page

### Fixed
- **Flexible Designer canvas vs. live page mismatches** — three separate same-day bugs (font default, button box model, z-index stacking) traced to the Designer canvas and live renderer independently hand-computing the same sub-element style/position and silently drifting apart; z-index specifically: a text/card block's sub-elements always painted at implicit `z-index:auto` while any sibling Volt/image block got an explicit `z-index`, so "Send to back" on the Volt could never actually put it behind overlapping text
- **Flexible Designer: Multi/Dynamic section canvas height was viewport-dependent** — computed from the operator's live browser panel size instead of the section's authored `designerCanvasH`, so the same saved section showed a different total canvas height depending on who had the Designer open
- **Live render: Multi/Dynamic free-canvas sections rendered only one band tall** — the section's aspect-ratio and the background/content plate box were missing the `× multiLimit` factor, so a saved multi-band design was squeezed into a box sized for a single band (companion fix to the Designer-side height bug above)
- **Volt Studio: closing the embedded Volt editor discarded unsaved work silently** — the outer modal's ✕ and backdrop-click now check for unsaved changes and warn before discarding, matching the editor's own Save/Done buttons which already persisted correctly
- **Admin: a stale unsaved Flexible Designer draft could silently override newer saved section data** on reopen — now compared against the section's own last-saved timestamp, with a resume/discard prompt when the draft is older
- **Media Library: Select Media picker listed every already-registered file twice** — the picker merges DB-backed media with a raw filesystem scan to surface unregistered files, but compared an absolute DB URL against a relative filesystem path, so the de-dupe check never matched and every registered file also appeared as a second "unregistered" card with a different (stale) file size

---

## [2026-05-09] Session (continued 3)

### Added
- **Media Library overhaul** (`app/admin/media/`): Full rebuild with DB-backed storage:
  - Folder sidebar (`MediaFolderTree.tsx`) — create/rename/delete folders, right-click context menu, drag-and-drop assets onto folder targets with visual highlight
  - Asset grid with pagination (10/20 per page), full-text search, MIME type filter
  - **Multi-select bulk operations** — checkbox per asset card, bulk move to folder, bulk delete (confirmation required)
  - `upload-simple` route now passes `folderId` from query param, creates DB record and returns `mediaId`
  - `MediaMoveModal` tree picker for moving single or multiple assets to any folder
  - `MediaAsset` + `MediaFolder` DB-backed (Prisma) — all uploads visible in gallery pickers
- **Activity log auto-cleanup** (`lib/audit-log.ts`): Entries older than 30 days are pruned on every write — log is now bounded to 30 days ("monthly")
- **Audit logging wired** to media upload, media delete, and media move actions

### Fixed
- **Activity log only logged logins** — now also logs media uploads, deletions, and file moves
- **Changelog page only showed root** `CHANGELOG.md` which was stale (last entry March 2026). Root file now consolidates all history; `docs/CHANGELOG.md` path removed from admin changelog page

### Changed
- Root `CHANGELOG.md` is now the single source of truth for all version history (previously split between committed root file and gitignored `docs/CHANGELOG.md`)

---

## [2026-05-09] Session (continued)

### Fixed
- **Gallery media picker now shows uploaded images**: Root cause was the media library uploading via `upload-simple` (filesystem only, no DB record), while the gallery picker queries `/api/media` (DB-backed). The picker received a successful but empty response and never fell through to the filesystem fallback. Fixed by updating the media library admin to use the DB-backed `/api/media/upload` route and list/delete via `/api/media`. Also fixed `MEDIA_URL` default from `http://localhost:3000/uploads` to `/uploads` so stored asset URLs are relative and work in any environment. **Note:** Images uploaded before this fix have no DB record — re-upload them via Media Library to use them in the gallery.
- **Maintenance mode now applies to standalone pages**: `/standalone/[slug]` and STANDALONE-type pages at `/{slug}` were previously excluded from the maintenance mode check in `app/layout.tsx`. Changed `isPublicRoute` to only exclude `/volt-preview` and `/maintenance-preview` (not all isolated routes), so standalone pages now show the maintenance page when maintenance mode is enabled.

---

## [2026-05-09] Session

### Added
- **Gallery feature** — full photo gallery system:
  - `GalleryCategory` + `GalleryImage` Prisma models with migration (`20260509000000_gallery_feature`)
  - `GALLERY` value added to `PageType` enum
  - 6 API routes: `GET/POST /api/admin/gallery/categories`, `GET/PUT/DELETE /api/admin/gallery/categories/[id]`, `GET/POST /api/admin/gallery/categories/[id]/images`, `PATCH/DELETE /api/admin/gallery/categories/[id]/images/[imageId]`, `POST /api/admin/gallery/categories/[id]/reorder`, `GET /api/gallery/cta-images`
  - Admin UI at `/admin/content/gallery`: two-panel master-detail, dnd-kit drag-to-reorder, multi-select media picker, caption/alt editor
  - Public gallery at `/gallery/[slug]`: masonry grid, pure-React lightbox, floating category drawer
  - `/gallery` hub page redirects to first active category
  - `gallery-cta` Flexible Designer block: parallax photo collage background (mouse parallax on desktop, auto-drift on mobile), stats chips, accent-word highlight, CTA button
  - **Gallery** entry added to sidebar Content section
  - Gallery docs added to in-app documentation
- **Landing page preview** (`/preview/landing-page`): admin-gated preview route renders slug `/` sections exactly as public homepage; dismissable "Preview Mode" badge; Preview button in landing page admin toolbar
- **MediaPickerModal multi-select mode**: new `multi` + `onSelectAssets` props for selecting multiple assets by ID; backwards-compatible (existing `onSelect(url)` unchanged); selection indicators (blue tick + outline); confirm button shows count

---

## [2026-05-08] Session (continued 2)

### Added
- **SMTP test without save** (`app/api/settings/email/test/route.ts`): New dedicated endpoint for testing email settings using form values directly — no save required first. If `smtp_pass` is the masked placeholder `••••••••`, falls back to the stored DB password. Fixes the previous behaviour where the test button always returned "Email not configured" unless settings were saved first.

### Fixed
- **Client config survives demo seeds** (`prisma/seed-showcase.ts`, `prisma/seed-v6.ts`): Demo seeds no longer delete `brand_tokens`, SMTP settings, CMS update config, or GitHub credentials from `SystemSettings`. Wipe now uses `{ where: { key: { notIn: CLIENT_CONFIG_KEYS } } }` to preserve client-configured keys. `seed-v6.ts` also stops deleting `SiteConfig`, and uses `upsert` with `update: {}` for company/contact settings so existing client values are never overwritten by generic demo data.

---

## [2026-05-08] Session (continued)

### Added
- **Mosaic / Bento layout mode in Flexible Designer** (`public/flexible-designer.html`): New "Mosaic / Bento Gallery" option in the Layout Type selector. Row height and gap sliders. Per-block mosaic preset selector (s-lg, s-md, s-sm, s-tall, s-wide, s-mid) — maps to `[colSpan, rowSpan]` pairs on a 12-col grid. Canvas preview uses a correct `nextFree[]` per-column occupancy algorithm to simulate auto-flow placement without overlapping tiles. Mosaic state (rowH, gap, per-block preset) included in undo history (snapshotState/applySnapshot).
- **Section Header/Footer config in Flexible Designer** (`public/flexible-designer.html`): New "Section Header" config box with eyebrow, heading, subheading fields + Centered/Split pill toggle (split mode adds a lead paragraph column). New "Section Footer" config box with enable toggle, left text, and button label/href. All fields serialised in buildJson() — header variant only emits `'split'` (not the default 'centered'), sectionLead only emits when variant is split. Footer only emits when enabled and at least one field is filled.
- **Steps block type in Flexible Designer** (`public/flexible-designer.html`): New "Steps" drag card in Block Library. Props panel: add/remove/edit step rows (number, heading, subtext), number-column-width slider (48–200px), row-dividers checkbox, last-divider checkbox. Canvas thumbnail shows first 3 steps. Round-trips correctly through buildJson() → DesignerBlock renderer.
- **Photo Strip block type in Flexible Designer** (`public/flexible-designer.html`): New "Photo Strip" drag card in Block Library. Props panel: columns slider (1–8), height slider (80–600px), gap slider (0–32px), hover-brightness checkbox, per-image URL inputs with file picker + remove. Canvas thumbnail shows image cells (bi-image placeholder when no src). Round-trips through buildJson() → DesignerBlock renderer.

### Fixed
- `public/flexible-designer.html`: `applyPresetById()` called undefined `renderProps()` and `autoSaveDraft()` — corrected to `renderPropsPanel()` and `autoSave()`.
- `public/flexible-designer.html`: Section header/footer fields now included in snapshotState/applySnapshot so Ctrl+Z correctly restores eyebrow, heading, footer text etc. Header/footer fields cleared when applying a preset so stale values don't carry over.
- `public/flexible-designer.html`: `setHeaderVariant()` and `toggleSectionFooter()` now call `pushHistory()` as first line so toggling is undoable.
- `public/flexible-designer.html`: `addStripImage()` now calls `renderCanvas()` so the photo-strip thumbnail updates immediately when a new image row is added.

---

## [2026-05-08] Session

### Added
- **Hero Stacked Heading Editor** (`SlideEditor.tsx`): New "Heading Mode" toggle in the Overlay tab — Classic (single heading, unchanged) or Stacked (multi-row `headingRows[]`). Stacked mode adds an eyebrow field (text + colour picker), up to 5 heading rows each with text, font size (px), font weight, colour picker, and animation select. Rows are drag-reorderable via a grip handle (drag on handle only — text fields remain selectable). Switching to Stacked copies the existing heading into the first row so no content is lost.
- **Hero Stats Strip** (`HeroCarouselEditor.tsx` + `HeroCarousel.tsx`): New "Stats Strip" tab at the carousel level. Enable/disable toggle + drag-reorderable item list (Bootstrap icon input + text + delete). Max 6 items. Renders as a frosted-glass bar (`rgba(0,0,0,0.55)` + `backdrop-filter: blur(8px)`) pinned at the hero bottom, icon accent colour from `var(--cms-accent)`. Slide controls shift up automatically.
- **Flexible Designer Preset System**: 7 built-in section layout presets in `lib/designer-presets.ts` — About Grid, Services Grid, How It Works, Contact Split, Stats Banner, Features Alternating, Team Grid. Each is a complete `designerData` JSON object with realistic placeholder content.
- **Presets Gallery Modal** (`PresetsGalleryModal.tsx`): Full-screen modal with CSS wireframe thumbnails, shown automatically when creating a new FLEXIBLE section. 8 cards (7 presets + Start Blank).
- **Layouts Tab in Flexible Designer**: New "Layouts" tab in the left sidebar of the designer HTML shows all 7 presets as a list with "Apply" buttons and a confirmation dialog before replacing section content.
- **`contact-form` block type** (`FlexibleSectionRenderer.tsx`): New block for FLEXIBLE sections — configurable fields (name, email, phone, message, subject), custom submit label, success message, optional `emailTo` override. Submits to `/api/forms/submit`. Dark/light aware via `darkBg` prop.
- **`how-steps` block type** (`FlexibleSectionRenderer.tsx`): Numbered step card with dashed horizontal connector line extending right (hidden on last step via `isLast` prop). Accent colour from `var(--cms-accent)`.
- **Placeholder SVG images**: `/public/images/placeholder-tall.svg`, `placeholder-wide.svg`, `placeholder-portrait.svg` — used by preset definitions as image block defaults.
- **Types** (`types/section.ts`): Added `statsStrip` to `HeroSection.content`; added `ContactFormBlockProps` and `HowStepsBlockProps` interfaces.
- **In-app docs** (`lib/admin/docs-content.ts`): Updated Hero Carousel docs (stacked heading, stats strip), Flexible Elements docs (contact-form, how-steps, preset gallery), block count 14→16.

### Fixed
- `FlexibleSectionRenderer.tsx`: Changed `--brand-accent` CSS variable references to `--cms-accent` to match the brand token system emitted by `lib/brand-tokens.ts`.

---

## [2026-05-07] Session

### Added
- **Template import — HTML & ZIP**: `Import Template` button on Template Library page. HTML import runs the CMS integration analyser immediately. ZIP import auto-converts images to WebP (via Sharp), uploads them to `/images/uploads/`, wires each as a `{{cms.media.SLOTNAME}}` variable, bundles non-minified JS inline before `</body>`, and concatenates CSS files into the template CSS field.
- **CMS Integration Analyser** (`Analyse` button on every standalone template card): Opens a modal that scans the template HTML and shows every integration point — forms (with a CMS form dropdown), images/backgrounds/videos (with a per-occurrence Media Library picker), phone/email (one-click `{{cms.phone}}` / `{{cms.email}}` replacement), and external CDN stylesheets (informational). Fixes are applied live in `workingHtml` state and persisted with a single **Save** click.
- **`lib/template-import-utils.ts`**: Shared utility module for both import routes. Contains `analyzeHtml`, `processZip`, `uploadImageBuffer`, `uploadSvgBuffer`, `replaceLocalRef`, `isLocalPath`, `toSlotName`, `dedupeSlotName`. Moving `processZip` here (away from a route file) fixed a Next.js cross-route import build failure on client OVB instances.
- **`POST /api/templates/import`**: Accepts `.html`/`.zip`, delegates to shared utilities.
- **`GET|POST|PATCH /api/templates/{id}/analyze`**: GET analyses stored HTML + returns CMS form pages; POST re-imports from ZIP and updates DB in place; PATCH saves inline HTML fixes.
- **`data-src` and `data-background` detection**: Lazy-loaded images and Swiper/hero-slider backgrounds are now detected by the analyser.
- **Analyse modal shows ALL image sources**: `analyzeHtml(html, false)` (non-local-only mode) surfaces every `<img src>`, `data-src`, `poster`, `background-image`, `data-background`, and video `src` — including CDN URLs and absolute paths — so admins can replace any placeholder with a real CMS media file.
- **ZIP re-import** inside Analyse modal: Drop a new ZIP at any time to refresh images, JS, and CSS in-place without losing other template metadata.
- **Re-linkable at any time**: The Analyse button is always available on standalone template cards. Any image not yet replaced with a `{{cms.*}}` variable reappears as linkable on every subsequent open.
- **Docs**: `docs/TEMPLATE_IMPORT.md` — full reference for import workflow, analyser types, inline fixes, CMS variables, and API endpoints.

### Fixed
- Build failure on OVB Docker builds: `app/api/templates/[id]/analyze/route.ts` was importing `processZip` directly from another route file (`app/api/templates/import/route.ts`). Next.js does not allow cross-route imports. Moved `processZip` to `lib/template-import-utils.ts`; both routes now import from the shared lib.

---

## [2026-05-05] Session

### Added
- **Multi-entry-point routing**: Every enabled page type (Standalone, Full, Form, PDF, Designer) now serves at a clean `/{slug}` URL with no prefix. Middleware detects STANDALONE pages via an internal edge-safe API and rewrites to `/standalone/{slug}` internally — the browser always sees `/{slug}`.
- **Standalone pages suppress navbar/footer**: `layout.tsx` detects standalone pages at `/{slug}` and applies isolated rendering (no site nav/footer), same as `/standalone/*` direct routes.
- **`/standalone/{slug}` permanent redirect**: Old bookmarked or indexed `/standalone/{slug}` URLs permanently redirect (308) to `/{slug}` so search engines and browsers update automatically.
- **Template Library — "Use as Page" button**: Standalone templates now have a rocket-icon button that creates a live published Standalone page in one step — enter title + slug, click Create, page is live at `/{slug}` immediately.
- **CMS Forms (`/cms-forms.js`)**: Public vanilla-JS helper for standalone pages. Add `<script src="/cms-forms.js"></script>` and `data-cms-form` on any form to get the full OTP verification → leads pipeline → admin email notification flow, with no framework dependencies.
- **Admin pages list**: Added "Sections" filter tab and stat card for Full Page type. Preview URLs and page list display now show `/{slug}` for all page types (no `/standalone/` prefix shown).
- **Standalone editor — Forms snippet**: Variables tab in the Standalone HTML Editor now shows the CMS Forms integration snippet with full attribute reference.
- **In-app docs** (`/admin/documents`): Updated Standalone page docs (URL, template-to-page workflow, CMS Forms integration guide), Template Library docs (Use as Page feature), fixed all `/standalone/{slug}` URL references to `/{slug}`.

### Fixed
- `StandalonePageEditorModal.tsx`: Preview URL in modal header updated from `/standalone/{slug}` to `/{slug}`.

---

## [2026-03-31] Session

### Added
- **Volt Studio — Canvas Overflow / Bleed**: `canvasOverflow: 'visible'` setting per design; per-layer `bleed` checkbox lets images, text, and slots extend outside the card boundary. Bleed zone shown as a hatched dashed indicator around the artboard in the designer.
- **Volt Studio — Carousel / Multi-Slide**: Full carousel system on `VoltElementData` — unlimited named slides each with slot content overrides and per-layer visibility. Five transition types (fade, slide-left, slide-right, scale, flip) with Anime.js v4. Prev/next arrows (minimal/rounded/pill styles), dot indicators, auto-play with configurable interval.
- **Volt persistence — `designerData` column**: New `designerData Json?` column on `VoltElement` model stores the full designer payload. Fixes loss of `canvasOverflow`, `carousel`, `flipCard`, `tiltEnabled` and other fields that previously weren't persisted.
- **Docs — Canvas Overflow & Bleed** topic added to Volt Designer section in in-app docs.
- **Docs — Carousel / Multi-Slide** topic added to Volt Designer section in in-app docs.

### Fixed
- `VoltStudio.tsx`: Save handler now always preserves the database element ID — designer payload's empty `id` was overwriting the real DB id, causing PUT requests to fail silently and names to stay "New Design".
- Anime.js v4 carousel transitions: `JSAnimation` has no `.finished` property; fixed by wrapping `animate()` in a `Promise` with `onComplete: () => resolve()`.

---

## [2026-03-27] Session

### Added
- **Google Integration tab** on `/admin/content/seo` — 6-step guided checklist for connecting site to Google:
  1. Set canonical base URL (auto-detected)
  2. Verify site in Google Search Console (manual + step-by-step instructions)
  3. Submit sitemap to Google (manual + copy-to-clipboard URL)
  4. Connect GA4 Analytics (saves measurement ID, auto-injects gtag.js on all public pages)
  5. Claim Google Business Profile (manual + instructions)
  6. Request page indexing (manual + instructions)
- **GA4 auto-injection** — root layout reads `ga4_measurement_id` from SystemSettings and injects Google Analytics `gtag.js` script on all public pages (validated against `/^G-[A-Z0-9]+$/i`)
- **API route** `GET/PUT /api/admin/google-setup` — stores manual step completions + GA4 ID in SystemSettings
- **GoogleSetupTab component** (`components/admin/GoogleSetupTab.tsx`) — progress bar, expandable step cards, copy-to-clipboard helpers, direct Google links, manual toggles

### Fixed
- **Volt Designer: floating action panel always visible** — duplicate `display` property in inline style (`display:none;...display:flex;`) meant the panel never hid. Removed duplicate, toggle logic now works correctly
- **Volt Designer: multi-select visual feedback** — Ctrl+click in layers panel only called `renderLayers()`, not `renderCanvas()`, so dashed selection boxes never appeared on canvas
- **Volt Designer: multi-select drag** — clicking a layer in a multi-select group called `selectLayer()` which reset `multiSelectIds`, breaking the group. Now preserves multi-select when clicking within the group
- **CMS Update System: upstream merge never ran** — `dispatchWorkflow` in `lib/github-actions.ts` sent `{ ref }` without `inputs: { merge_upstream: "true" }`, so the upstream-merge job was always skipped on client CMS instances
- **CMS Update System: deploy never pulled new Docker image** — stop+start fallback restarted the old container. Added Portainer Docker API image pull (`/api/endpoints/{id}/docker/images/create`) before restart
- **CMS Update System: push rejection on concurrent runs** — added `git pull --rebase` before push in upstream merge step
- **SEO Wizard crash** — `if (!show) return null` placed between `useState` and `useCallback`/`useEffect` hooks violated React's rules of hooks. Moved early return after all hook declarations

### Changed
- Deploy template (`deploy/client-deploy-template.yml`) and master deploy (`.github/workflows/deploy.yml`) updated with image pull + rebase fixes
- Client repos (ovbreadymix-cms, sonic-cms) patched directly via git clone + push (`.gitattributes merge=ours` on `deploy.yml` blocks upstream propagation)
- In-app docs (`lib/admin/docs-content.ts`) updated with Google Integration section
- CLAUDE.md updated with SEO/Google topic mapping

---

## [Unreleased — design-overhaul branch]

### Added

- **3D Asset Admin Page** (`/admin/volt-3d`): full version management UI — list assets, expand per-asset version accordion, download GLB/.blend, activate version, delete asset
- **Volt Studio sidebar sub-menu**: Vector Designs + 3D Assets split into separate sub-items
- **Multi-format 3D viewer**: `volt-3d-viewer.html` now supports GLB, GLTF, FBX, OBJ via auto-detection or manual FORMAT OVERRIDE dropdown in the 3D Objects modal; format badge shown top-right in viewer
- **3D thumbnail preview in Volt Designer**: after previewing a version in the modal, a JPEG thumbnail is auto-captured from the Three.js renderer (150ms settle) and stored on `layer.object3DData.thumb`; canvas renders thumbnail image instead of dashed placeholder once available
- **Layer grouping** (`Ctrl+G`): select multiple layers and group them; group accordion in layer panel; collapse/expand; ungroup; delete group with children
- **Layer + group renaming**: double-click name or click hover pencil icon (✏) to rename inline on any layer or group

### Removed

- Trigger Events UI removed from 3D object layer properties panel (feature deferred)

---

## [Unreleased — previous sprints]

### Added
- **Animated Background System for FLEXIBLE sections** (`lib/anim-bg/`)
  - 8 preset animation types: `floating-shapes`, `moving-gradient`, `particle-field`, `waves`, `parallax-drift`, `3d-tilt`, `custom-code`, `3d-scene`
  - Configurable layered stack — up to 3 simultaneous animation layers per section
  - Per-layer controls: opacity, blend mode (`normal`, `multiply`, `screen`, `overlay`, `soft-light`), color palette toggle
  - Intensity overlay: semi-transparent veil to keep content readable over animations
  - `IntersectionObserver` pause/resume — animations stop when section leaves viewport
  - `prefers-reduced-motion` hard-stop — no animations start on accessibility-reduced-motion OS setting
  - Mobile degradation — only `floating-shapes` and `moving-gradient` run on `<768px` viewports
  - "Animation" tab added to `FlexibleSectionEditorModal` (between Background and Text Overlay)
  - Full round-trip persistence via `content.animBg` JSONB — no DB migration required
  - Three.js `3d-scene` layer with GLTFLoader for `.glb` model uploads
  - Monaco Editor code tab for `custom-code` layer type (admin-only)
- Mobile-responsive hero carousel with mobile-specific images and background colors
- Custom background color support (hex colors in addition to presets)
- Color palette system for sections (colorPalette, colorPaletteHarmony, colorPaletteLocked)
- Multi-screen section support (contentMode: "single" or "multi")
- Text overlay support for normal sections with animations
- Triangle overlay mobile-responsive scaling

### Fixed
- Section CSS scoping to prevent conflicts with admin modals and Monaco Editor
- Triangle overlay rendering and z-index issues
- Navigation scroll context to use #snap-container
- Bootstrap class consistency in hero carousel position classes

### Changed
- Section styles now scoped to #snap-container
- Background color type now accepts both preset names and custom hex colors
- Navigation functions now use snap container as scroll context
- Anime.js v4 API throughout (`animate(targets, props)`, `ease:`, `resume()`)

---

## [2026-02-16] - Mobile Enhancements & Bug Fixes

See [CHANGES_2026-02-16.md](./CHANGES_2026-02-16.md) for detailed documentation.

### Added
- Mobile background colors for hero carousel slides
- Mobile-specific image support (portrait-oriented)
- Custom hex color support for section backgrounds
- Automatic dark background detection with luminance calculation
- Color palette fields (colorPalette, colorPaletteHarmony, colorPaletteLocked)
- Multi-screen section mode (contentMode: "single" or "multi")
- Text overlay support for normal sections

### Fixed
- Section CSS scoping issues with admin modals
- Triangle overlay clipping and z-index problems
- Bootstrap class consistency (changed from Tailwind classes)
- Navigation scroll context (now uses #snap-container)
- Triangle overlay mobile scaling

### Changed
- Section styles scoped to #snap-container to prevent conflicts
- Background color type now supports custom hex colors
- Navigation utilities updated for snap container integration
- Mobile detection added to hero carousel component

---

## [2026-02-13] - Scroll Snap System Rewrite

### Added
- Snap container wrapper (`#snap-container`) for scroll snap system
- CSS-only scroll snap implementation
- Internal scrolling for long-content sections

### Fixed
- Chromium scroll snap reliability issues
- Viewport snap behavior inconsistencies

### Changed
- Moved scroll snap from html element to wrapper div
- Removed JavaScript snap controller
- Updated navbar scroll detection to use snap container

### Removed
- SmartSnapController (conflicted with CSS mandatory snap)
- JavaScript-based snap manipulation

---

## [2026-02-10] - Section Height & Scroll Mechanics

### Added
- 100vh section mechanics with internal scroll containers
- Section content wrapper for overflow handling
- Padding controls for sections (paddingTop, paddingBottom)

### Fixed
- Section height consistency across pages
- Content overflow in long sections

### Changed
- All sections now enforce 100vh height
- Long content scrolls internally via .section-content-wrapper
- Removed external margins on sections (use internal padding)

---

## [2026-02-07] - Prototype Migration & Shape Manual

### Added
- Shape manual prototype page features
- Triangle overlays and section wrappers
- Advanced visual effects from prototype

### Changed
- Migrated prototype features to gavin branch
- Updated scroll snap system to match prototype behavior

---

## [2026-01-28] - Pages Feature Implementation

### Added
- Dynamic page creation system (full pages, PDF pages, form pages)
- Page management admin interface
- Footer integration with dynamic pages
- PDF page display with embed/download modes
- Custom form builder with field editor
- Reserved slug protection

### Changed
- Updated footer links to support dynamic page routes
- Enhanced section editor with multi-page support

---

## [2026-01-20] - Canvas Editor & Visual Builder

### Added
- GrapesJS-based visual canvas editor
- 18 draggable element types (text, image, button, layout containers, Bootstrap components)
- Hierarchical layers panel
- Properties panel with styling controls
- Device mode switching (mobile/tablet/desktop)
- Element nesting system
- Keyboard shortcuts for editor

### Changed
- Admin interface with canvas editor route
- Section types to include freeform canvas sections

---

## [2026-01-15] - Section-Based Architecture

### Added
- Dynamic section system with 7 section types:
  - hero-carousel
  - text-image
  - stats-grid
  - card-grid
  - banner
  - table
  - freeform
- Section manager with enable/disable and reordering
- DynamicSection renderer component
- Backend API structure for section data

### Changed
- Pages now use section-based architecture
- All content controlled via backend configuration
- Sections can be reordered and toggled without code changes

---

## [2026-01-10] - Initial Setup

### Added
- Next.js 16 project structure with App Router
- React 19 and TypeScript configuration
- Tailwind CSS v4 with HeroUI component library
- Prisma ORM with PostgreSQL database
- Admin authentication system with JWT
- Basic layout components (Navbar, Footer, Section)
- Hero carousel component
- Mobile-first responsive design approach

---

## Reference Links

- **Detailed Changes**: [CHANGES_2026-02-16.md](./CHANGES_2026-02-16.md)
- **Project Documentation**: See `docs/` folder (gitignored, local only)
- **CLAUDE.md**: Configuration for Claude Code
- **README.md**: Project overview and setup instructions

---

Last Updated: 2026-05-09
