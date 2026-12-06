# BetaSync

Connect your AlphaSmart to a WebUSB-capable browser to download documents,
back up applets, and manage files and settings. Your documents stay on your
computer and device; BetaSync does not send them to a server or save them in
browser storage.

BetaSync is an early release. A limited check on an AlphaSmart 3000 verified
backups, file creation, rename, and File-key assignments. Broader Neo, browser,
Android, and operating-system compatibility still needs testing.

## Run locally

Requires Python 3 and a Chromium browser with WebUSB support. There are no npm
dependencies or build step. From this directory, run:

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Open <http://127.0.0.1:4173>, then choose **Connect Neo**. If Node.js is installed,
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

For an AS3000 RAM dump, use [Capture RAM](capture.html) for Small ROM entry
instructions, WebUSB acquisition, and an automatic timestamped BIN download. The
`02`/`17` recovery exchanges and the RAM dump payload/trigger constants live in
`src/recovery/capture-commands.js`.
The independent [RAM image browser](recovery.html) opens raw BIN images,
reconstructs candidate files, and scans for orphaned text. Review candidates
one at a time and download the individual files you want to keep.
See [recovery notes](research/usb/recovery-page.md) for prerequisites and limits.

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
hardware test report live in [research/](research/README.md). To run the host
suite, use Node.js 18 or later and run `npm test`.

## Acknowledgments and license

We thank [AlphaSync](https://github.com/tSoniq/alphasync), our primary community
protocol reference, and [NeoTools](https://github.com/isotherm/neotools) for their
protocol research. Our research also includes independent reverse engineering
of AlphaSmart Manager and device ROMs.

BetaSync independently implements the AlphaSmart protocol and is licensed under
the [MIT License](LICENSE).
