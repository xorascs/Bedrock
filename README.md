# Bedrock

**English** · [Русский](README.ru.md)

**[⬇ Download the Windows installer](https://github.com/xorascs/Bedrock/releases/latest)**

Bedrock is an Obsidian-style note app for a small team. Notes are ordinary `.md` files in a folder on your disk; edits sync in real time through Cloudflare (free plan). The full feature list and architecture are in [FEATURES.md](FEATURES.md) (in Russian).

## Install (team members, Windows)

1. Download `Bedrock-Setup-<version>.exe` from the [latest release](https://github.com/xorascs/Bedrock/releases/latest) (or get it from your vault owner) and run it. The installer is not code-signed, so Windows SmartScreen will warn you: click **More info** → **Run anyway**.
2. Click **Sign in with Google** and sign in with the address the server owner has allowed. If Google says "access blocked", the owner must add your address as a test user (Google Cloud → Audience → Test users).
3. Choose a folder on your computer: an empty one or an existing Obsidian vault. Notes and settings stay in that folder and on the vault's server.
4. Check the connection: Settings → Server → **Check**. You should see "Connected as …".

To connect to your own server or sign in with an access key, click **Own server and access key** on the first screen. You can change the server address and vault later in Settings → Server.

To update, run the new installer over the old one. Notes and settings are kept.

## Run from source

You need Node.js 22.12 or newer and Windows (for building the installer). Run `npm install` in the root first.

```powershell
npm install
```

In one terminal, start the sync server (local Cloudflare, http://localhost:8787):

```powershell
npm run server
```

In another, start the app. Without Google configured (see [Build the installer](#build-the-installer)), the first screen asks for the server address (`http://localhost:8787`), the vault and your name. Then choose the vault folder (an existing Obsidian vault works):

```powershell
npm run app
```

A second "user" on the same computer (separate settings and its own folder):

```powershell
$env:BEDROCK_PROFILE='bob'; npm run app
```

Checks: `npm test` (protocol and end-to-end server test) and `npm run typecheck`.

## Build the installer

Google sign-in needs two values from an OAuth client of type **Desktop app** (Google Cloud → APIs & Services / Google Auth Platform → Clients):

1. Put the client ID in `server/wrangler.jsonc` → `GOOGLE_CLIENT_ID` (the server accepts only tokens from this client), then deploy the server.
2. Put the ID and the secret in `app/.env.local` (git ignores this file):

   ```
   MAIN_VITE_GOOGLE_CLIENT_ID=…apps.googleusercontent.com
   MAIN_VITE_GOOGLE_CLIENT_SECRET=GOCSPX-…
   ```

3. Build the installer:

   ```powershell
   npm run dist -w app
   ```

You get `app/dist/Bedrock-Setup-<version>.exe` (about 120 MB). Colleagues need neither Node.js nor the project, and the default server address is already set. Raise `version` in `app/package.json` before each new build. There is no auto-update yet: a new version is installed over the old one.

Without `app/.env.local` the build still works, but Google sign-in is disabled and only access keys remain.

**The client secret ends up inside the installer.** Google does not treat a desktop client secret as strictly confidential, but do not publish `app/.env.local`, and think before publishing installers. If the secret leaks, reset it in Google Cloud. Old installers will then stop signing in, so distribute a new build.

## Make your own version

Everything below is needed for your own copy: your own server, your own Google sign-in and your own installer.

1. **Prerequisites:** Windows, Node.js 22.12 or newer, a free Cloudflare account and, for Google sign-in, a Google account.
2. **Clone and install:** `git clone <this repository>`, then `npm install` in the root.
3. **Deploy your server.** In `server/wrangler.jsonc` set `name` to a name of your own (it becomes part of the address, so it must be unique) and `TIMEZONE` to your time zone. Then:

   ```powershell
   cd server
   npx wrangler login
   npm run deploy -w server
   ```

   Note the address that is printed (`https://<name>.<subdomain>.workers.dev`).

4. **Point the app at your server.** Replace `https://bedrock-server.bedrock-server.workers.dev` with your address in two places: `app/src/renderer/src/App.tsx` (`DEFAULT_SERVER`) and `app/src/renderer/src/VaultSwitcher.tsx` (`serverUrl`). If you skip this, your installer connects to the original server.
5. **Let people in** (access keys, Google, or both):
   - Keys: `npm run user:add -w server -- alice`, which prints a key once.
   - Google: follow step 6 first, then `npm run google:add -w server -- alice alice@example.com`.
6. **Google sign-in (optional).** In Google Cloud Console create a project, then open **Google Auth Platform**:
   - fill in the app name and support email, choose **External** as the audience, add a contact email and accept the policy;
   - under **Clients**, create a client of type **Desktop app** and copy its client ID and secret;
   - under **Audience → Test users**, add the addresses of your team.

   Put the client ID in `server/wrangler.jsonc` → `GOOGLE_CLIENT_ID` and deploy the server again. Put the ID and the secret in `app/.env.local` (see [Build the installer](#build-the-installer)). Without Google, leave `GOOGLE_CLIENT_ID` empty and skip this step.
7. **Build:** `npm run dist -w app`, which produces `app/dist/Bedrock-Setup-<version>.exe`.

Notes:
- Only a Windows installer is configured (NSIS). macOS and Linux builds are not set up.
- `appId` in `app/electron-builder.yml` is `notes.bedrock.app`. Change it if your build must install next to the original. The `bedrock://` link is registered by whichever build started last.
- Automatic updates need an https folder with `latest.yml`: set `BEDROCK_UPDATE_URL` at build time and the address in Settings → Updates.
- Do not commit `app/.env.local`, `server/.dev.vars` or `app/dist`.

## Cloud server (Cloudflare)

Deployed at **https://bedrock-server.bedrock-server.workers.dev** (free plan, Worker + Durable Object).

After changing `server/`, redeploy (run `npx wrangler login` in the `server` folder first):

```powershell
npm run deploy -w server
```

### Google sign-in

On first launch: **Sign in with Google** → sign in in the browser → choose the vault folder. The session is kept, and the Google token is encrypted by the OS. After 14 days without use the app signs out. You can change this in Settings → Server (1, 7, 14, 30 days, or never).

The server accepts only listed accounts (secret `GOOGLE_<name>`, which holds the address):

```powershell
npm run google:add -w server -- alice alice@gmail.com
```

Read-only and per-vault access: `--read-only`, `--vaults main,docs`. To remove an account or list them: `npm run google:remove -w server -- alice`, `npm run google:list -w server`.

The Google OAuth client (type "Desktop app", project Bedrock in Google Cloud) is set at build time in `app/.env.local` (not in git):

```
MAIN_VITE_GOOGLE_CLIENT_ID=…apps.googleusercontent.com
MAIN_VITE_GOOGLE_CLIENT_SECRET=GOCSPX-…
```

The same ID is in `server/wrangler.jsonc` → `GOOGLE_CLIENT_ID`: the server accepts only tokens from this client. While the app is in Google's **Testing** mode, only test users can sign in, and they must sign in again every 7 days. To open it to everyone, fill in a home page and a privacy policy link on the Branding page, then go to Audience and click **Publish app**.

### Access keys

Without Google, use personal keys. The server stores only the SHA-256 of each key (secret `USER_<name>`). Without a key, or with someone else's, the server answers 401.

Issue a key to a member (name: Latin letters, digits and `_`; the key is shown once, so pass it on privately):

```powershell
npm run user:add -w server -- alice
```

Revoke access and list members:

```powershell
npm run user:remove -w server -- alice
```

```powershell
npm run user:list -w server
```

In the app, on the first screen choose **Own server and access key** (or later Settings → Server), then enter the server, the vault (for example `main`) and your key. The key is encrypted by the OS and sent only to that server, in the connection header.

### Your own server

Anyone can run their own server on Cloudflare's free plan and connect the app to it:

1. Clone the repository, run `npm install`, then in the `server` folder run `npx wrangler login`.
2. In `server/wrangler.jsonc`, change `name` (the address becomes `https://<name>.<your-subdomain>.workers.dev`). Leave `GOOGLE_CLIENT_ID` as it is if you want Google sign-in with the ready-made app.
3. Run `npm run deploy -w server`, then `npm run google:add -w server -- <name> <email>` (or `user:add` for keys).
4. In the app: Settings → Server → **Server address** → **Check** → **Save and reconnect**.

## What works now

- Real-time collaborative editing of a note, with colleagues' cursors and names.
- Who is online and in which note (avatars in the list and in the status bar).
- A folder on disk: colleagues' edits are written to `.md` files; files changed by another program (Obsidian, git, an editor) are picked up and sent to everyone.
- Offline work: edits are saved locally and merged without conflicts when you reconnect.
- Create, rename and delete notes; the first load of an existing folder.
- **Live Preview**: headings, **bold**, *italic*, ~~strikethrough~~, ==highlight==, `<u>underline</u>`, `code`, quotes, lists, task checkboxes, rules, tables, callout blocks, tags, `%%comments%%`, syntax-highlighted code blocks, and images by link. Markup shows only where the cursor is. There is a source mode and a reading mode (Ctrl+E).
- **Properties** (frontmatter), with a panel like Obsidian's: text, numbers, dates with a calendar, checkboxes, lists and tag chips; add (Ctrl+;), rename, delete.
- **Links** `[[note]]`, `[[note|text]]`, `[[note#heading]]`: autocomplete after `[[`, click to follow (in source mode, Ctrl+click), clicking a missing note creates it; the number of backlinks is in the status bar.
- **Graph**, global and local (around a note, with depth): filters (search, tags, only existing notes, orphans), colour groups, arrows, node size, link thickness, forces.
- **Rename** a note or folder and all links to it are updated in every note (keeping `#heading` and `|alias`).
- **Folder tree**: drag a note into a folder, rename a folder by double-clicking, create a note inside a folder; empty folders are removed from disk.
- **Search** (Ctrl+Shift+F) with Obsidian syntax: words, `"phrase"`, `-exclude`, `OR`, `file:`, `path:`, `content:`, `tag:`, `line:`, `section:`, `task:`, `task-todo:`, `task-done:`, `match-case:`, `[property]`, `[property:value]`, `/regex/`. Each result shows the matching lines.
- **Quick switcher** (Ctrl+O, Shift+Enter creates a note) and the **command palette** (Ctrl+P).
- Panels: **tags** with counts, **backlinks** and **unlinked mentions** (with a "Link" button), **outgoing links**, and an **outline** that jumps to headings.
- **Templates** (Alt+T): notes from a templates folder, with variables `{{title}}`, `{{date}}`, `{{time}}`, `{{date:D MMMM YYYY}}`; template properties are merged with the note's properties. Insert the current date and time.
- **Daily notes** (Alt+D, calendar icon; if two people open "today" at the same moment, the server creates one note for both) and **unique notes** (`YYYYMMDDHHmm`). Folder, format and template are set in "Vault settings" (shared by the team).
- **Bookmarks** (shared): notes and saved searches.
- **Embeds** `![[Note]]`, `![[Note#Section]]`, `![[Note#^block]]`, shown in Live Preview and in reading mode, updated when the source changes.
- **Hover preview** for links (in the editor, hold Ctrl).
- **Attachments**: images, PDFs, audio and video in the vault folder sync to everyone (up to 50 MB per file). Paste from the clipboard or drag into a note; `![[picture.png|240]]`, `![[file.pdf#page=2]]`, `![](picture.png)`; files open from the tree. The server stores them by SHA-256 in the Durable Object (R2 is off on the account); after a download the hash is checked.
- **Tabs**: Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+1…9. Ctrl+click or middle-click opens in a new tab. Each tab has its own history (Alt+← / Alt+→). Tabs can be dragged and are remembered.
- **Canvases** (`.canvas`, Obsidian / JSON Canvas format): text cards with Markdown, notes and files from the vault (drag from the tree or from your computer), groups, arrows with labels, 6 colours. Double-click the canvas for a new card; drag from a card's edge to link (onto empty space, the link creates a new card). Shift+drag selects with a rectangle, the wheel scrolls, Ctrl+wheel zooms, Shift+1 shows everything, Delete, Ctrl+Z / Ctrl+Shift+Z. Each card is a separate record, so simultaneous edits to different cards don't clash. Colleagues' cursors are visible with their names.
- **Bases** (`.base`, Obsidian Bases format): table, cards (with cover images) and list views; filters `and`/`or`/`not`, formulas, sorting (including by clicking a header), grouping, limits, summaries (sum, average, median, unique…); search within a view, copy to CSV, a new note in the base's folder. Double-clicking a cell changes the note's property. View settings are saved in the base's YAML; the "YAML" button opens the whole file. Obsidian formula language: `file.*`, `note.*`, `formula.*`, `this`, `if()`, `now()`, `today()`, `date()`, dates ± `"1 week"`, string, number and list methods (`filter`/`map`/`reduce`), `file.hasTag()`, `file.inFolder()`, `file.hasLink()`, `/regex/.matches()`.
- Embedding bases and canvases in notes: `![[Books.base]]`, `![[Books.base#View]]`, a ```` ```base ```` block, `![[Board.canvas]]`, in Live Preview and in reading mode.
- **Split view**: the buttons above the tabs split right or down (also in Ctrl+P). Each pane has its own tabs and history; the border between panes can be dragged; a pane closes with its X or with its last tab. A file opens in the pane you clicked last. The right panel (links, outline) and the status bar apply to that pane. The layout is saved.
- **Formulas** `$…$` and `$$…$$` (LaTeX via KaTeX) and **Mermaid diagrams** in a ```` ```mermaid ```` block, in Live Preview and in reading mode. "$5 and $10" stays plain text, and a formula error is shown in red.
- **Version history** (clock icon in the file header, or Ctrl+P → "File version history"): the last 5 changes to a file, with author and time. A change is one person's consecutive edits (until a 2-minute pause, or until someone else edits the file). Click one to see a diff like GitHub's: removed lines in red, added lines in green, with 3 lines of context. You can restore the file to its state before any of these changes. History is kept on the server, which must run this version of the code.
- **Shared trash** (trash icon on the left): deleted files (notes, canvases, bases and attachments) with who deleted them and when. Restoring brings the file back for everyone with its contents. Files deleted by another program also end up here. Entries older than 30 days are removed automatically.
- A custom title bar; on Windows, the window buttons take the theme colours (with Snap Layouts).
- Shortcuts: Ctrl+N, Ctrl+O, Ctrl+P, Ctrl+Shift+F, Ctrl+F / Ctrl+H (find and replace in a note), Ctrl+Shift+K (delete line), Ctrl+G (graph), Ctrl+E, F2 (rename), Alt+D, Alt+T, Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+Shift+H (highlight), Ctrl+Shift+S (strikethrough), Ctrl+= / Ctrl+− / Ctrl+0 (zoom), Ctrl+R (reload the window), F12 (developer tools).
- Appearance (⚙): theme, text and monospace fonts, font size, line width.

### Added in version 0.6 (all P1 and P2 items from FEATURES.md, except the web version)

- **Files**: folders (including empty ones), duplicate, move (including several files at once), context menus for files and folders, tree sorting, path filter, expand/collapse all, "reveal current file", excluded files, a place for new notes and attachments, link format, a template for new notes, "Rebuild cache", all file types (programs and scripts are never synced), "who edited last".
- **Bookmarks**: files, folders, searches, headings, blocks, graph, links; nested groups; drag and drop.
- **Window**: pinned tabs, Ctrl+Shift+T, moving tabs between panes, stacked tabs, Ctrl+Alt+click opens in a new pane, separate windows, layouts (save, open, delete), side panels can move between sides, a configurable button ribbon.
- **Editor**: folding of headings and lists, line numbers, guides, smart lists, pasting HTML as Markdown, "/" slash commands, Vim mode, RTL, multiple cursors (Alt+click), table editing from the right-click menu, coloured highlights `==🔴…==`, footnotes, YouTube/X/Vimeo via `![](url)`, `#invert`, custom callout types, links to headings and blocks (including search across the whole vault with `[[##` and `[[^^`), aliases in suggestions, property types across the vault.
- **Search and navigation**: brackets and sub-queries, `block:`, `ignore-case:`, `[property:null]`, comparisons `[property:<5]`, sorting, recent queries, "explain query", a ```` ```query ```` block; pinned and recent commands; aliases in the quick switcher.
- **Panels**: tag tree with rename across the vault, all properties with rename, outline with drag-to-reorder sections, footnotes, comments, mentions.
- **Canvases**: menus for cards and links, web pages, bases and folders on a canvas, alignment and layout, snap to grid, Alt-copy, export to PNG, jump to a group.
- **Bases**: filters "all / any / none" with nested groups, group order and hiding, Kanban, map, CSV export.
- **Collaboration**: comments on the margin with replies, @mentions with notifications, "follow a colleague" (click their avatar), read-only users.
- **Other**: merging notes and extracting a selection into a new note, slides, voice recorder, export to PDF, built-in browser, CSS snippets, colour schemes and accent colour, configurable shortcuts, turning modules on and off, several vaults, `bedrock://open?file=…` links, opening `.md` files from outside the vault, auto-update (needs an https folder address in settings), team plugins ([PLUGINS.md](PLUGINS.md), in Russian), English interface (Settings → Interface language).

Server: a public site built from notes (`/site/<vault>/`, enabled in "Publish"), a REST API and an MCP server for Claude, with tokens ([server/API.md](server/API.md), in Russian).

```powershell
npm run token:add -w server -- name
```

```powershell
npm run user:add -w server -- name --read-only
```

A key for some vaults only (without `--vaults`, a key opens every vault on the server):

```powershell
npm run user:add -w server -- name --vaults main,docs
```

The public site is cached at Cloudflare's edge for 60 seconds, so visitors and search engines don't wake the vault (the free plan has a daily limit). After you unpublish a note or set a password, the public version may stay visible for up to a minute. The cache works only on your own domain; on `*.workers.dev`, turn on "Hide from search engines". The site password is stored as PBKDF2 with a salt.

"Today" for entries written through the REST API and MCP uses the team's time zone (Vault settings → "Team time zone"; the first client to connect sets it).

## Structure

- `shared/`: the protocol and sync client (shared by the app, the server and the tests).
- `server/`: Cloudflare Worker + Durable Object. One vault = one object with its own SQLite.
- `app/`: Electron. `main` (disk access, watching the folder), `preload` (the bridge to the window), `renderer` (React, CodeMirror 6, Yjs).
