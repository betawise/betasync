# Transfers first, optional synchronization later

Keep BetaSync as the project name. The first release is a file-transfer utility:
connect, list, preview, download. Experimental uploads now use prepared plans,
explicit destinations and byte-for-byte readback. Physical-device qualification
is still required. There is no automatic synchronization yet.
The UI should name concrete actions rather than present a misleading Sync button.

## Why not automatic sync now?

Browser-managed storage (localStorage, IndexedDB, or OPFS) belongs to the browser
origin. It can hold preferences, hashes, and a comparison baseline; it is not an
ordinary user-visible backup folder. This version does not persist documents in
browser storage or send them to a server.

The File System Access API can grant access to a folder the user selects. That
makes explicit folder backup and eventual two-way comparison feasible on supported
browsers. Permissions can need renewal. USB and file-system grants are separate;
USB access does not grant disk access. A closed page is not a dependable background
USB sync service.

References: [File System Access API](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access),
[WebUSB device requirements](https://developer.chrome.com/docs/capabilities/build-for-webusb).

## Sequence

1. Read-only catalog enumeration (numbered and named files), indexed raw downloads,
   stored-byte previews, and visible errors.
2. Verify device-side direct-mode activation through a helper applet or BetaWriter,
   then browser reads on real hardware and supported OSes. Keep WebUSB as the
   primary transport. Investigate a custom device-side EP0 engine for automatic
   Windows WinUSB binding; see [the descriptor investigation](../compatibility/windows-winusb.md).
3. Verified text encoding/export and one-way dated folder
   backups with a manifest. Never silently overwrite existing backups.
4. Qualify the implemented raw-file replacement and new-ID applet installation
   workflows on disposable hardware. Text import and new-file creation remain separate work.
5. Optional user-initiated folder synchronization with a plan preview.

Real sync requires a persistent baseline: device identity (or explicit user
pairing when no serial is available), applet/slot identity, local mapping, and
content hashes for both sides at the last accepted sync. Names and reported byte
lengths are insufficient change detectors; no trustworthy modification timestamp
has been established. Slot replacement, rename, deletion, a new device, and missing
permissions need explicit rules.

Compare both sides against the baseline. If both changed, show a conflict and keep
both versions until the user chooses. Record the new baseline only after each
transfer succeeds and is verified. Start without deletion propagation. Store
handles/baselines in IndexedDB if needed, request folder permissions from a user
action, and retain ordinary downloads as a fallback. This is useful sync while the
page is open, rather than an unattended desktop sync agent.

BetaManager would describe the initial transfer UI, but suggests broader device
administration. BetaSync remains a reasonable name with the current capabilities
stated plainly and sync reserved for the later comparison workflow.
