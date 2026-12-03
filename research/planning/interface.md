# Interface organization

The main task is selecting an applet and downloading one of its files. A single
native applet dropdown defaults to ID `a000` (normally AlphaWord). The same
layout works in portrait and landscape; a sidebar is unnecessary. Selecting a
file reveals the preview and text/raw download and upload/edit actions.

Applet image backup and settings are under a collapsed Applet actions section.
Bulk applet images, device diagnostics and experimental writes have their own
collapsed sections. Write preparation, recovery downloads and separate apply
remain mandatory. Applet deletion is not implemented and has no active control.
Icons accompany visible action labels; native selects and details preserve
keyboard operation. Mobile controls wrap and forms become a single column.

## References

- [Filestash file browser screenshot](https://www.filestash.app/img/screenshots/feature1.png)
  and [file viewer screenshot](https://www.filestash.app/img/screenshots/viewerpage.png):
  file browsing with actions close to the selected content.
- [ESP Web Tools](https://esphome.github.io/esp-web-tools/) and its
  [device actions screenshot](https://esphome.github.io/esp-web-tools/static/screenshots/dashboard.png):
  keep device-specific operations out of the initial connection flow.

These are interaction references, not code or assets incorporated into BetaSync.
The final dropdown design follows the user's preference over a two-pane layout.

## Validation scope

Host UI tests exercise switching between namespaces with the same file index,
raw download from the correct applet, refusal of AlphaWord edits/text export for
other applets, unavailable namespaces, and returning to AlphaWord. Existing
write/recovery tests still pass. No physical USB writes were used for this UI
iteration. Live browser visual inspection was unavailable because the browser
control runtime failed to initialize; portrait/landscape layout still needs a
browser review.
