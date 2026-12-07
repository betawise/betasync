# Usage details, limits and local development

Technical usage notes and validation limits accompany the
[user guide](../README.md).

BetaSync is an early release. A limited check on an AlphaSmart 3000 verified
backups, file creation, rename, and File-key assignments. Broader Neo, browser,
Android, and operating-system compatibility still needs testing.

## Run locally

Requires Python 3 and a Chromium browser with WebUSB support. There are no application runtime npm
dependencies or build step. Prettier is a development-only dependency. From the repository root, run:

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Open <http://127.0.0.1:4173>, then choose **Connect device**. If Node.js is installed,
`npm start` runs the same server.

The device must already be in **direct USB mode** (`081e:bd01`). Normal keyboard
mode (`081e:bd04`) is unavailable to WebUSB. Use a trusted native tool to activate
direct mode if needed, then close that tool before connecting. Do not enter
firmware recovery mode for transfers.

WebUSB requires HTTPS or localhost and permission to access the device. Windows
requires the direct interface to use the built-in WinUSB driver; other systems
may require USB access permissions. Another application or browser tab holding
the device can prevent connection.

## Download documents and backups

For an AS3000 or Neo RAM dump, use [Capture RAM](../capture.html) for Small ROM entry
instructions, WebUSB acquisition, and an automatic timestamped BIN download. The
`02`/`17` recovery exchanges and the RAM dump payload/trigger constants live in
[capture-commands.js](../src/recovery/capture-commands.js).
The independent [RAM image browser](../recovery.html) opens raw BIN images,
supports explicit AS3000 3.01 and Neo 3.01 / 3.15 profiles, reconstructs
candidate files, and scans for orphaned text. Neo captures are 512 KiB BIN
files; matching MainROM signatures select the profile automatically. Uncertain
Neo captures open an advanced override, including partial images. See [Neo recovery qualification](usb/neo-recovery.md). Review candidates
one at a time and download the individual files you want to keep.
See [recovery notes](usb/recovery-page.md) for prerequisites and limits.

Choose an applet from the dropdown (AlphaWord is selected by default), then
select a file to see its preview and transfer controls:

- **Download raw** preserves the exact native bytes, including formatting.
  It works with numbered and named files. The preview shows ASCII only and may
  display unsupported characters or formatting as replacement characters.
- **Download text** uses the device's text conversion and the Neo US
  character map to produce UTF-8. It currently requires a document assigned to
  File 1–8. Named, unbound documents support raw backup only.
- **Back up all files** saves current-profile files and public metadata
  from accessible applet file namespaces. Settings and passwords are omitted.
- **Back up applet images** under **More backups** saves installed non-System applets. Open
  **Applet actions** to download an individual image, including System separately.

These ZIPs are logical backups, not complete memory images. There is no bulk
archive restore yet. Keep raw backups even when exporting text. Downloads are
checked before they are offered; after a transfer error, reconnect the device.

## Settings and experimental writes

Select an applet, expand **Applet actions**, then choose **Applet settings**.
Export a readable
`.ini` backup, or load one to preview proposed changes. Password values are
excluded. Unknown preferences and action settings remain read-only.

Expand **Upload & file tools** and enable **Experimental write controls** to
prepare supported changes:

- Create an empty AlphaWord document or rename an existing one.
- Assign or unassign File 1–8. A binding connects a document to a physical File
  key; occupied keys are refused.
- Edit reviewed System, AlphaWord, Beamer, and KeyWords preferences.
- Replace an existing document using a native raw backup.
- Install a regular applet with a new ID.

Review the prepared operation, download the recovery copy when offered, then
apply it separately. Successful writes require readback verification. Use
experimental writes only with disposable data: full document replacement and
applet installation have not been qualified on physical hardware, and an
interrupted write may leave partial data. There is no automatic rollback.

BetaSync does not yet provide automatic folder synchronization, plain-text
uploads, file deletion, applet replacement/removal, or firmware updates.

## Research and development

Protocol notes, compatibility investigations, validation procedures, and the
hardware test report live in [research index](README.md). To run the host
suite, use Node.js 18 or later and run `npm test`.

## Source formatting

From the repository root, run `npm ci` to install the pinned development
formatter. Use `npm run format` to format JavaScript, HTML, CSS, JSON, Markdown
and YAML, and `npm run format:check` to check without writing. The checked-in
Prettier configuration uses two spaces, single quotes in JavaScript, trailing
commas and a 100-column print width. Generated output and dependency directories
are excluded by `.prettierignore`.

CI checks formatting and runs tests under Node 22 for pull requests and pushes
to master. Pull requests do not publish Pages artifacts or deploy the site.
The application still runs directly as static files without npm or a build.
