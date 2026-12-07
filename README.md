# BetaSync

A browser-based companion for AlphaSmart 3000 and Neo: download your writing,
back up files and applets, and capture RAM for recovery. Your documents stay on
your computer and device; BetaSync does not upload them or keep them in browser
storage.

## Download your writing

1. Open BetaSync in Chrome or another browser with WebUSB support.
2. Connect your AlphaSmart by USB and close other programs using it.
3. Choose **Connect device**, then select your AlphaSmart in the browser chooser.
4. Select an applet and a file, then choose **Download text** or **Download raw**.

Text download is available for AlphaWord documents assigned to File 1–8. Use
raw download for other files, or to preserve the original formatting. Keep raw
backups even when you also export text.

**Back up all files** downloads a ZIP of accessible files. **More backups →
Back up applet images** saves installed applets. These backups are separate from
a complete RAM capture. There is no one-click restore of a backup ZIP.

## Capture RAM and recover writing

Open [Capture RAM](capture.html) and follow the on-screen steps. The guided
capture supports **AlphaSmart 3000 (256 KiB)** and **Neo (512 KiB)** and downloads
a timestamped BIN backup automatically. Keep that original BIN file.

For supported captures, continue into the image walker to review the
writing one file at a time, check its boundaries, and download what you recognize.
Already have a BIN? Open it in [RAM recovery](recovery.html).

Device and format detection runs automatically, using retained MainROM clues
and capture size. Supported profiles cover AS3000 System 3.01 and Neo System
3.01 / 3.15. If the evidence is missing or ambiguous, an advanced override lets
you choose a known format; other firmware versions remain unqualified.

Recovery shows what remains in the image; missing or overwritten writing cannot
always be recovered. Capture is destructive last-resort recovery: read the
warning and try normal transfers first. Opening an existing BIN does not change
the device.

Recovery didn’t work? You can [report a problem](https://github.com/betawise/betasync/issues/new?template=recovery-report.yml)
or reply to our Reddit announcement. Reports help even without a dump. Keep
your original BIN, but don’t attach it publicly by default: it can contain
private or deleted writing, filenames and passwords. If you’re willing to
share one, discuss a method with a maintainer first.

## Connection help

Use the HTTPS site and a browser that supports WebUSB. Windows may require the
WinUSB driver; Linux may require USB permissions. Close other apps or browser
tabs using the device before connecting.

The normal file manager requires direct USB mode; keyboard mode is not enough.
A native AlphaSmart tool may be needed to switch modes first. Small ROM is used
only for the separate guided RAM capture, not normal document transfers.

## Settings and file changes

**Applet actions** provides settings and individual applet backups. Supported
settings can be exported to an INI file; password values are omitted.

**Upload & file tools** contains experimental controls for creating, renaming,
assigning and replacing files, editing supported settings, and installing new
applets. Review each proposed change and keep the offered recovery copy. Use
disposable data for experimental writes; interrupted transfers can leave partial
data, and there is no automatic rollback.

BetaSync is an early release. Device and browser coverage is still limited.
It does not yet offer automatic synchronization, plain-text uploads, file
deletion, applet replacement/removal, or firmware updates.

## Development and research

See [research](research/README.md) for compatibility evidence, technical limits,
protocol details and reproducible tests, including [local development and usage
notes](research/usage-and-limits.md).

## Credits and license

Thanks to [AlphaSync](https://github.com/tSoniq/alphasync) and
[NeoTools](https://github.com/isotherm/neotools) for their protocol research.
BetaSync independently implements the AlphaSmart protocol and is licensed under
the [MIT License](LICENSE).
