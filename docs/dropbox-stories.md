# Studio stories

The homepage matches new files in Dropbox export/render/output folders against real planning items. It does not create shared links, copy media into the repository, or use a team-wide service token. Each viewer can only discover and stream files their own Dropbox permits.

## One-time setup

1. In the [Dropbox App Console](https://www.dropbox.com/developers/apps), select a Studio Yoko scoped app, or create one with **Full Dropbox** (an App Folder cannot see the existing project folders). Enable only `files.metadata.read` and `files.content.read`. Do not enable write or sharing scopes.
2. Register this exact OAuth redirect URI: `https://yoko-planning.vercel.app/dropbox/stories`. Enable additional Dropbox users for a team rollout.
3. Set the **public App key** as `NEXT_PUBLIC_DROPBOX_STORIES_APP_KEY` in the production Vercel environment and rebuild. No App secret is used. On Home, each viewer selects **Verbind Dropbox**.

Authorization uses PKCE and a short-lived Dropbox user token stored in session storage. Logout clears it. The viewer can reconnect when it expires. Planning never sees a Dropbox password.

## What shows up

While Home is visible, it checks for recent video and image exports every five minutes and when returning to the tab. Searches are bounded per file extension, over the last 30 days. Subfolders of numbered export folders are supported; archive/proxy folders are skipped. Project matching uses distinctive title words in the path; tied matches are not attributed. A story shows the **planning team**, not a guessed exporter. Playback uses a temporary Dropbox URL, with an ordinary Dropbox link if the browser cannot preview the file.

Media links that already exist on an item also work, with their attachment date rather than an invented export date. If there are no renders, separately labelled planning cards show current/recent work. Project files and access settings remain unchanged.
