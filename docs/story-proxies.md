# Optional Mac previews

Disabled unless STORY_WORKER_SHA256 is configured. No hosted transcoding,
Dropbox write scopes or public links. Existing hosting requests, local disk,
bandwidth and Dropbox storage still count toward their respective allowances.
Do not enable without confirming the private destination and cost limits.

On one trusted studio Mac with the connected Dropbox account synced directly
to ~/Library/CloudStorage/Dropbox, use Node 24 and the system /usr/bin/avconvert.
Use a private ~/Library/Application Support/Yoko Stories directory (0700).
Place story-proxies.mjs there. Generate a unique random 32-byte lowercase hex
worker.key (0600) there, and configure only the SHA-256 digest of the 64
ASCII hex characters (no newline) as STORY_WORKER_SHA256 on production.
Redeploy. Never copy a planner, Dropbox or database credential to the worker.
The worker key grants read access to approved paths and hashes, not playback.

Run manually once and verify Dropbox sync and a real playback. Install
scripts/nl.studioyoko.story-proxies.plist in ~/Library/LaunchAgents with
__WORKER_PATH__ replaced by the absolute script path. Bootstrap in the user's
launchd GUI domain. Jobs run at 09:05, 13:05 and 17:35 Mac local time. No
processing while the Mac is off. Keep the account logged in. Use a private,
unshared /Yoko Stories Proxies directory; never select it as an export root.
Output is <Dropbox content hash>.mp4. Only smaller copies are kept, up to
1 GB total. Leave created.json on the Mac; it identifies generated files for
expiry and avoids deleting changed copies. The age limit is 30 days from the
source render date, falling back to the source file date. Cleanup runs on a
successful queue check. Removing a post prevents playback through the planner;
it does not immediately remove a cached file from the private Dropbox folder.

To disable, bootout the agent, unset the digest and redeploy. Without the task
there is no automatic cleanup. Review remaining private previews separately.
