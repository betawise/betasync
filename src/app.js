import { checkDestination, fileName, fileSlot } from './file-management.js';
import { decodeNeoText, textDownloadName } from './text.js';
import {
  exportSettingsIni,
  importSettingsIni,
  settingsDownloadName,
  settingNumber,
} from './settings.js';
import { NeoSession, previewText, downloadName } from './protocol.js';
import { appletDownloadName, MAX_APPLET } from './images.js';
import { WebUSBTransport } from './usb.js';

const $ = (id) => document.getElementById(id);
const rawEncodingNote =
  'Raw preview shows ASCII; formatting and other characters may appear as �. Raw downloads preserve every byte. AlphaWord text export uses the device’s conversion for files assigned to File 1–8.';
let session = null,
  device = null,
  busy = false,
  files = [],
  selected = null,
  content = null;
let generation = 0,
  currentApplet = 0xa000;
let settingsView = null;
const settingsInputs = new Map();
let applets = [],
  pendingPlan = null,
  recovery = null,
  backupOffered = false,
  activeWrite = null;
const supported = window.isSecureContext && Boolean(navigator.usb);
function status(message, error = false) {
  $('status').textContent = message;
  $('status').classList.toggle('error', error);
}
function controls() {
  $('connect').hidden = Boolean(session);
  $('connect').disabled = busy || !supported;
  $('disconnect').hidden = !session;
  $('disconnect').disabled = busy;
  $('refresh').disabled = busy || !session;
  $('applet-picker').disabled = busy || !session;
  $('edit-file').disabled = busy || !session || !selected || currentApplet !== 0xa000;
  $('edit-file').title =
    currentApplet === 0xa000
      ? 'Upload a raw backup, rename, or change the File key'
      : 'Editing is currently supported for AlphaWord only';
  $('download-text').title =
    currentApplet === 0xa000 && selected?.slot
      ? 'Export using the device’s text conversion'
      : 'Text export requires an AlphaWord file assigned to File 1–8';
  $('write-fields').hidden = !$('enable-writes').checked;
  $('backup-ram').disabled = $('backup-rom').disabled = busy || !session;
  $('download').disabled = busy || !content;
  $('download-text').disabled =
    busy || !session || currentApplet !== 0xa000 || !selected?.slot || !(selected.flags & 4);
  document.querySelectorAll('.file, .applet-read').forEach((button) => {
    button.disabled = busy || !session;
  });
  const writes = $('enable-writes').checked;
  const alphaWord = currentApplet === 0xa000;
  $('enable-writes').disabled = busy;
  for (const id of ['metadata-name', 'metadata-slot', 'prepare-metadata'])
    $(id).disabled = busy || !session || !writes || !alphaWord || !selected;
  for (const id of ['create-name', 'create-slot', 'prepare-create'])
    $(id).disabled = busy || !session || !writes || !alphaWord;
  if (
    selected &&
    $('metadata-name').value === selected.name &&
    Number($('metadata-slot').value) === (selected.slot || 0)
  )
    $('prepare-metadata').disabled = true;
  $('load-applets').disabled = busy || !session;
  $('file-upload').disabled = busy || !session || !writes || !alphaWord;
  $('applet-upload').disabled = busy || !session || !writes;
  $('prepare-file').disabled =
    busy || !session || !writes || !alphaWord || !selected || !$('file-upload').files.length;
  $('prepare-applet').disabled = busy || !session || !writes || !$('applet-upload').files.length;
  $('commit-write').disabled =
    busy ||
    !session ||
    !writes ||
    !pendingPlan ||
    (pendingPlan.kind !== 'applet' && !backupOffered);
  $('cancel-write').disabled = busy;
  $('download-recovery').disabled = busy;
  $('export-settings').disabled = busy || !settingsView;
  $('settings-upload').disabled = busy || !settingsView;
  $('import-settings').disabled = busy || !settingsView || !$('settings-upload').files.length;
  $('prepare-settings').disabled =
    busy ||
    !session ||
    !writes ||
    !settingsView ||
    ![...settingsInputs].some(
      ([key, input]) =>
        input.value !== String(settingsView.records.find((record) => record.key === key).value),
    );
  for (const input of settingsInputs.values()) input.disabled = busy || !session || !writes;
}
function clearPreview() {
  clearPlan();
  selected = null;
  content = null;
  $('file-detail').hidden = true;
  $('preview-kind').textContent = 'STORED-BYTE PREVIEW';
  $('encoding-note').textContent = rawEncodingNote;
  $('preview-title').textContent = 'Select a file';
  $('preview-meta').textContent = 'Choose a file after connecting.';
  $('preview').textContent = 'Your words will appear here.';
}
function render() {
  $('files-title').textContent = session && files ? `Files · ${files.length}` : 'Files';
  $('files').replaceChildren();
  if (!files?.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = session
      ? files === null
        ? 'This applet does not expose a file catalog. Use Applet actions for settings or an image backup.'
        : 'No files in this applet.'
      : 'Connect your AlphaSmart to browse files.';
    $('files').append(empty);
  }
  for (const file of files || []) {
    const button = document.createElement('button');
    button.className = 'file';
    button.setAttribute('aria-pressed', String(selected?.index === file.index));
    const slot = document.createElement('span');
    slot.className = 'slot';
    slot.textContent = file.slot ? `F${file.slot}` : '•';
    const label = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = file.name;
    const size = document.createElement('small');
    size.textContent = `${file.length.toLocaleString()} bytes${currentApplet === 0xa000 && !file.slot ? ' · Unassigned' : ''}`;
    label.append(name, size);
    button.append(slot, label);
    button.onclick = () => read(file);
    $('files').append(button);
  }
  controls();
}
async function operate(action) {
  if (busy) return;
  busy = true;
  controls();
  const token = generation;
  try {
    await action(token);
  } catch (error) {
    if (token !== generation) return;
    if (error.name === 'NotFoundError') status('Connection cancelled.');
    else {
      if (session?.failed) {
        $('device-info').hidden = true;
        session = null;
        device = null;
        files = [];
        clearPreview();
        $('device-label').textContent = 'Disconnected after a transfer error';
        applets = [];
        clearSettings();
        render();
        renderApplets();
      }
      status(error.message || 'Could not communicate with the Neo.', true);
      $('connection-help').open = true;
    }
  } finally {
    busy = false;
    activeWrite = null;
    controls();
  }
}
$('connect').onclick = () =>
  operate(async (token) => {
    status('Choose a Neo in direct USB mode.');
    const granted = navigator.usb.getDevices ? await navigator.usb.getDevices() : [];
    const known = granted.filter((item) => item.vendorId === 0x081e && item.productId === 0xbd01);
    const chosen =
      known.length === 1
        ? known[0]
        : await navigator.usb.requestDevice({ filters: [{ vendorId: 0x081e, productId: 0xbd01 }] });
    const transport = new WebUSBTransport(chosen);
    const next = new NeoSession(transport);
    try {
      status('Opening direct USB interface…');
      await transport.open();
      status('Connecting to the Neo’s System applet…');
      await next.initialize();
      status('Reading device and firmware information…');
      const info = await next.getDeviceInformation();
      const listing = await next.listFiles((done, total) =>
        status(`Reading catalog: ${done} / ${total}…`),
      );
      if (generation !== token) {
        await transport.close();
        return;
      }
      const installed = await next.listApplets();
      if (generation !== token) {
        await transport.close();
        return;
      }
      device = chosen;
      session = next;
      files = listing;
      applets = installed;
      currentApplet = 0xa000;
      renderApplets();
      $('device-label').textContent = chosen.productName || 'AlphaSmart Neo';
      const details = $('device-info');
      details.replaceChildren();
      details.hidden = false;
      for (const [label, value] of [
        ['Firmware', `${info.name} · reported revision ${info.revision}`],
        ['Build', info.build || 'Not reported'],
        ['Installed System', `${info.system.name} ${info.system.version}`],
        [
          'USB',
          `081e:bd01 · direct mode · transport protocol ${info.protocolVersion == null ? 'unknown' : '0x' + info.protocolVersion.toString(16).padStart(4, '0')}`,
        ],
        ['Revision bytes', info.revisionBytes],
        ['Hardware bytes (uninterpreted)', info.hardwareBytes],
      ]) {
        const row = document.createElement('p');
        row.textContent = `${label}: ${value}`;
        details.append(row);
      }
      clearPreview();
      render();
      status(`Connected. ${files?.length || 0} files found. Select a file to read it.`);
    } catch (error) {
      const phase = $('status').textContent;
      await transport.close().catch(() => {});
      throw new Error(`${phase} ${error.message}`, { cause: error });
    }
  });
$('refresh').onclick = () =>
  operate(async (token) => {
    clearPreview();
    controls();
    status('Reading file attributes…');
    const listing = await session.listFiles((done, total) => {
      if (generation === token) status(`Reading catalog: ${done} / ${total}…`);
    }, currentApplet);
    if (generation !== token) return;
    files = listing;
    render();
    status(`Catalog refreshed. ${files?.length || 0} files found.`);
  });
function read(file) {
  return operate(async (token) => {
    clearPlan();
    content = null;
    selected = file;
    $('file-detail').hidden = false;
    $('metadata-name').value = file.name;
    $('metadata-slot').value = String(file.slot || 0);
    render();
    $('preview-kind').textContent = 'STORED-BYTE PREVIEW';
    $('encoding-note').textContent = rawEncodingNote;
    $('preview-title').textContent = file.name;
    $('preview').textContent = 'Reading from Neo…';
    status(`Reading ${file.name}…`);
    const bytes = await session.readFile(
      file,
      (done, total) => {
        if (generation === token)
          status(
            `Reading ${file.name}: ${done.toLocaleString()} / ${total.toLocaleString()} bytes`,
          );
      },
      currentApplet,
    );
    if (generation !== token) return;
    content = bytes;
    // Bound DOM size independently of the complete lossless download.
    const shown = bytes.subarray(0, 64000);
    $('preview').textContent = previewText(shown) || '(Empty file)';
    $('preview-meta').textContent =
      `${bytes.length.toLocaleString()} stored bytes read and checksum verified${shown.length < bytes.length ? ' · preview limited to 64,000 bytes' : ''}`;
    status(`${file.name} is ready to download. The Neo’s file has not been changed.`);
  });
}
function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('download').onclick = () => {
  if (content && selected && !busy) download(content, downloadName(selected));
};
$('download-text').onclick = () =>
  operate(async (token) => {
    const file = selected;
    if (currentApplet !== 0xa000 || !file?.slot || !(file.flags & 4)) return;
    status(`Exporting ${file.name} through File ${file.slot}…`);
    const bytes = await session.readTextFile(file, (done, total) => {
      if (generation === token)
        status(`Reading text: ${done.toLocaleString()} / ${total.toLocaleString()} bytes…`);
    });
    if (generation !== token) return;
    const text = decodeNeoText(bytes);
    download(text, textDownloadName(file), 'text/plain;charset=utf-8');
    $('preview-kind').textContent = 'PLAIN-TEXT EXPORT · NEO US';
    $('encoding-note').textContent =
      'This is native plain text converted to UTF-8 with the Neo US character map. Formatting and hidden regions are omitted; forms are not expanded. Download raw backup preserves the original stored bytes.';
    $('preview').textContent = text.slice(0, 64000) || '(Empty file)';
    $('preview-meta').textContent =
      `${bytes.length.toLocaleString()} converted bytes, checksum and binding verified · UTF-8 download${text.length > 64000 ? ' · preview limited to 64,000 characters' : ''}`;
    status(
      'Text download offered. The raw backup remains available; text export does not change the Neo’s file.',
    );
  });
function clearPlan() {
  pendingPlan = null;
  backupOffered = false;
  $('write-review').hidden = true;
}
function renderApplets() {
  const picker = $('applet-picker');
  picker.replaceChildren();
  const listing = [...applets];
  if (!listing.some((applet) => applet.id === 0xa000))
    listing.unshift({ id: 0xa000, name: 'AlphaWord' });
  for (const applet of listing) {
    const option = document.createElement('option');
    option.value = String(applet.id);
    option.textContent = applet.name;
    picker.append(option);
  }
  picker.value = String(currentApplet);
  $('applet-tools').replaceChildren();
  const applet = applets.find((item) => item.id === currentApplet);
  if (applet) {
    const backup = document.createElement('button');
    backup.className = 'applet-read applet-download';
    backup.textContent = 'Download applet image';
    const downloadIcon = document.createElement('span');
    downloadIcon.textContent = '↓';
    downloadIcon.setAttribute('aria-hidden', 'true');
    backup.append(downloadIcon);
    backup.onclick = () =>
      operate(async (token) => {
        status(`Reading ${applet.name}…`);
        const bytes = await session.readApplet(applet, (done, total) => {
          if (generation === token) status(`Reading ${applet.name}: ${done} / ${total} bytes…`);
        });
        if (generation !== token) return;
        download(bytes, appletDownloadName(applet));
        status(`${applet.name} image downloaded.`);
      });
    const settings = document.createElement('button');
    settings.className = 'applet-read applet-settings';
    settings.textContent = 'Applet settings';
    const gear = document.createElement('span');
    gear.textContent = '⚙';
    gear.setAttribute('aria-hidden', 'true');
    settings.append(gear);
    settings.onclick = () => loadSettings(applet);
    $('applet-tools').append(backup, settings);
  }
  controls();
}
$('applet-picker').onchange = () =>
  operate(async (token) => {
    currentApplet = Number($('applet-picker').value);
    clearPreview();
    clearSettings();
    renderApplets();
    status('Reading files…');
    const listing = await session.listFiles(undefined, currentApplet);
    if (generation !== token) return;
    files = listing;
    render();
    status(
      listing === null ? 'No file catalog available for this applet.' : `${listing.length} files.`,
    );
  });
$('load-applets').onclick = () =>
  operate(async (token) => {
    const listing = await session.listApplets();
    if (generation !== token) return;
    applets = listing;
    renderApplets();
    status(`${applets.length} applets found.`);
  });
$('edit-file').onclick = () => {
  $('writes-panel').open = true;
  $('writes-panel').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  $('enable-writes').focus?.();
};
function showPlan(plan, sourceName) {
  pendingPlan = plan;
  $('write-review').hidden = false;
  $('writes-panel').open = true;
  if (plan.kind === 'metadata' || plan.kind === 'create') {
    $('write-description').textContent =
      plan.kind === 'create'
        ? `Create empty “${plan.name}” at catalog #${plan.index}, ${plan.slot ? 'File ' + plan.slot : 'unbound'}.`
        : `Rename “${plan.oldName}” → “${plan.name}”; assignment ${plan.oldSlot ? 'File ' + plan.oldSlot : 'unbound'} → ${plan.slot ? 'File ' + plan.slot : 'unbound'}.`;
    $('write-detail').textContent =
      'Keep the AlphaWord recovery ZIP before applying. Attribute application is not atomic; all AlphaWord files and their attributes must pass readback afterward.';
    $('commit-write').textContent =
      plan.kind === 'create' ? 'Create empty file' : 'Apply file changes';
  } else if (plan.kind === 'file') {
    $('write-description').textContent =
      `Replace “${plan.name}” (catalog #${plan.index}) using “${sourceName}”: ${plan.oldLength.toLocaleString()} → ${plan.newLength.toLocaleString()} stored bytes.`;
    $('write-detail').textContent =
      'Download and keep the recovery copy before replacing this file. Replacement truncates the destination and cannot be rolled back automatically. Success requires exact readback.';
    $('commit-write').textContent = 'Replace selected file';
  } else if (plan.kind === 'settings') {
    $('write-description').textContent =
      `Update ${plan.changes.length} preferences for “${plan.name}” (ID ${plan.id.toString(16).padStart(4, '0')}): ` +
      plan.changes
        .map((change) => `${change.label}: ${change.before} → ${change.value}`)
        .join('; ');
    $('write-detail').textContent =
      'Download and keep the prior-settings .ini before applying. Only the listed supported preferences are sent. Settings are not applied atomically; success requires readback verification.';
    $('commit-write').textContent = 'Apply settings changes';
  } else {
    $('write-description').textContent =
      `Install “${plan.name}” (ID ${plan.id.toString(16).padStart(4, '0')}) from “${sourceName}”: ${plan.size.toLocaleString()} bytes, ${plan.memory.toLocaleString()} bytes requested RAM.`;
    $('write-detail').textContent =
      'This programs flash. The ID must still be absent at write time. No applets will be removed, no broad erase will run, and the Neo will not be restarted automatically. Success requires exact image readback.';
    $('commit-write').textContent = 'Install new applet';
  }
  controls();
}
for (const id of ['metadata-name', 'metadata-slot', 'create-name', 'create-slot']) {
  $(id).oninput = $(id).onchange = () => {
    clearPlan();
    controls();
  };
}
$('create-slot').value = '0';
$('metadata-slot').value = '0';
for (const [button, kind] of [
  ['backup-ram', 'ram'],
  ['backup-rom', 'rom'],
]) {
  $(button).onclick = () =>
    operate(async (token) => {
      status(`Reading ${kind === 'ram' ? 'RAM files' : 'ROM/app images'}…`);
      const progress = (name, done, total) => {
        if (generation === token) status(`Backing up ${name}: ${done} / ${total}…`);
      };
      const bytes = await (kind === 'ram'
        ? session.backupRam(progress)
        : session.backupRom(progress));
      if (generation !== token) return;
      download(bytes, `betasync-${kind}-backup.zip`, 'application/zip');
      status(
        `${kind === 'ram' ? 'RAM files' : 'ROM/app images'} archive complete and download offered. No device writes were issued.`,
      );
    });
}
for (const [button, create] of [
  ['prepare-metadata', false],
  ['prepare-create', true],
]) {
  $(button).onclick = () =>
    operate(async (token) => {
      if (currentApplet !== 0xa000 || !$('enable-writes').checked || (!create && !selected)) return;
      const name = fileName($(create ? 'create-name' : 'metadata-name').value),
        slot = fileSlot(Number($(create ? 'create-slot' : 'metadata-slot').value));
      checkDestination(files, name, slot, create ? null : selected.index);
      clearPlan();
      status('Backing up AlphaWord and preparing file attributes…');
      const plan = await session.prepareFileManagement(create ? null : selected, { name, slot });
      if (generation !== token) return;
      recovery = {
        bytes: session.fileManagementBackup(plan),
        name: 'before-file-changes.zip',
        type: 'application/zip',
      };
      $('recovery').hidden = false;
      $('recovery-description').textContent =
        'AlphaWord raw files and public metadata before these changes are held in this tab until reload. Keep the recovery ZIP; settings and passwords are omitted.';
      showPlan(plan, '');
      status('File changes prepared. No attributes have been written.');
    });
}
$('prepare-file').onclick = () =>
  operate(async (token) => {
    const source = $('file-upload').files[0],
      destination = selected;
    if (currentApplet !== 0xa000 || !source || !destination || !$('enable-writes').checked) return;
    if (source.size > 0x80000 || !/\.raw$/i.test(source.name))
      throw new Error('Choose a trusted Neo .raw backup no larger than 512 KiB.');
    clearPlan();
    status('Reading the destination and preparing a recovery copy…');
    const bytes = new Uint8Array(await source.arrayBuffer());
    if (generation !== token) return;
    const plan = await session.prepareFileWrite(destination, bytes);
    if (generation !== token) return;
    recovery = {
      bytes: session.fileBackup(plan),
      name: `before-replace-${downloadName(destination)}`,
    };
    $('recovery').hidden = false;
    $('recovery-description').textContent =
      `Recovery copy for “${destination.name}” (${recovery.bytes.length.toLocaleString()} bytes) is held in this tab until reload. Keep a downloaded copy.`;
    showPlan(plan, source.name);
    status('Replacement prepared. No file bytes have been written.');
  });
$('prepare-applet').onclick = () =>
  operate(async (token) => {
    const source = $('applet-upload').files[0];
    if (!source || !$('enable-writes').checked) return;
    if (source.size > MAX_APPLET || !/\.os3kapp$/i.test(source.name))
      throw new Error('Choose a regular .OS3KApp image no larger than 2 MiB.');
    clearPlan();
    status('Inspecting image and checking inventory and space…');
    const bytes = new Uint8Array(await source.arrayBuffer());
    if (generation !== token) return;
    const plan = await session.prepareAppletInstall(bytes);
    if (generation !== token) return;
    showPlan(plan, source.name);
    status('Applet install prepared. No image bytes have been written.');
  });
function clearSettings() {
  settingsView = null;
  settingsInputs.clear();
  $('settings-panel').hidden = true;
}
function renderSettings() {
  $('settings-panel').hidden = !settingsView;
  $('settings-records').replaceChildren();
  settingsInputs.clear();
  if (!settingsView) return;
  $('settings-title').textContent = `${settingsView.applet.name} settings`;
  $('settings-summary').textContent =
    `${settingsView.records.length} records · ${settingsView.records.filter((record) => record.editable).length} editable preferences`;
  for (const record of settingsView.records) {
    const row = document.createElement('div');
    row.className = 'setting-row';
    const label = document.createElement('label');
    label.textContent = record.label;
    const info = document.createElement('small');
    info.textContent = `ID 0x${record.id.toString(16).padStart(4, '0')} · ${record.description || record.reason || 'Validated preference'}`;
    const left = document.createElement('div');
    left.append(label, info);
    let control;
    if (record.editable) {
      if (record.kind === 'option' || record.kind === 'applet') {
        control = document.createElement('select');
        const values = record.kind === 'option' ? record.choices : settingsView.appletIds;
        values.forEach((value, index) => {
          const option = document.createElement('option');
          option.value = String(value);
          option.textContent =
            record.kind === 'option'
              ? record.choiceLabels[index]
              : `${applets.find((applet) => applet.id === value)?.name || 'Applet'} (0x${value.toString(16).padStart(4, '0')})`;
          control.append(option);
        });
      } else {
        control = document.createElement('input');
        control.type = 'number';
        control.min = String(record.min);
        control.max = String(record.max);
        control.step = '1';
      }
      control.id = `setting-${record.key}`;
      label.htmlFor = control.id;
      control.value = String(record.value);
      control.className = 'setting-input';
      control.setAttribute('data-setting-key', record.key);
      control.oninput = control.onchange = () => {
        clearPlan();
        controls();
      };
      settingsInputs.set(record.key, control);
    } else {
      control = document.createElement('span');
      control.className = 'setting-observed';
      control.textContent =
        record.kind === 'redacted'
          ? 'Hidden · not backed up'
          : record.kind === 'unsupported'
            ? `Unsupported type 0x${record.type.toString(16)}`
            : record.kind === 'option'
              ? record.choiceLabels[record.choices.indexOf(record.value)]
              : String(record.value ?? record.text ?? 'Read-only');
    }
    row.append(left, control);
    $('settings-records').append(row);
  }
  controls();
}
function loadSettings(applet) {
  return operate(async (token) => {
    clearPlan();
    clearSettings();
    status(`Reading ${applet.name} settings…`);
    const snapshot = await session.getSettings(applet);
    if (generation !== token) return;
    settingsView = snapshot;
    renderSettings();
    $('settings-panel').scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    status(`${applet.name} settings loaded. Password values are omitted from backups.`);
  });
}
$('export-settings').onclick = () => {
  if (settingsView && !busy)
    download(
      new TextEncoder().encode(exportSettingsIni(settingsView)),
      settingsDownloadName(settingsView),
    );
};
$('settings-upload').onchange = () => {
  clearPlan();
  controls();
};
$('import-settings').onclick = () =>
  operate(async (token) => {
    const source = $('settings-upload').files[0];
    if (!source || !settingsView) return;
    if (source.size > 262144 || !/\.ini$/i.test(source.name))
      throw new Error('Choose a BetaSync .ini settings backup no larger than 256 KiB.');
    const sourceText = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer());
    if (generation !== token) return;
    const changes = importSettingsIni(sourceText, settingsView);
    renderSettings();
    for (const change of changes) settingsInputs.get(change.key).value = String(change.value);
    clearPlan();
    controls();
    status(`${changes.length} proposed preference changes loaded. No settings have been written.`);
  });
$('prepare-settings').onclick = () =>
  operate(async (token) => {
    if (!settingsView || !$('enable-writes').checked) return;
    const changes = [...settingsInputs].map(([key, input]) => ({
      key,
      value: settingNumber(input.value),
    }));
    clearPlan();
    status('Rechecking preferences and preparing a settings backup…');
    const plan = await session.prepareSettingsWrite(settingsView, changes);
    if (generation !== token) return;
    recovery = {
      bytes: new TextEncoder().encode(session.settingsBackup(plan)),
      name: `before-change-${settingsDownloadName(settingsView)}`,
    };
    $('recovery').hidden = false;
    $('recovery-description').textContent =
      `Prior-settings backup for “${plan.name}” is held in this tab until reload. Passwords are omitted; keep a downloaded copy.`;
    showPlan(plan, '');
    status('Settings changes prepared. No preferences have been applied.');
  });
$('download-recovery').onclick = () => {
  if (!recovery || busy) return;
  download(recovery.bytes, recovery.name, recovery.type);
  backupOffered = true;
  controls();
};
$('cancel-write').onclick = () => {
  clearPlan();
  controls();
  status('Prepared write cancelled.');
};
$('enable-writes').onchange = () => {
  clearPlan();
  controls();
};
$('file-upload').onchange = $('applet-upload').onchange = () => {
  clearPlan();
  controls();
};
$('commit-write').onclick = () =>
  operate(async (token) => {
    const plan = pendingPlan;
    if (!plan || !$('enable-writes').checked || (plan.kind !== 'applet' && !backupOffered)) return;
    clearPlan();
    controls();
    activeWrite = plan.kind;
    const progress = (done, total) => {
      if (generation === token)
        status(
          `Writing ${plan.name}: ${done.toLocaleString()} / ${total.toLocaleString()} bytes; readback follows…`,
        );
    };
    status(
      `Starting ${plan.kind === 'file' ? 'file replacement' : plan.kind === 'settings' ? 'settings update' : ['metadata', 'create'].includes(plan.kind) ? 'file metadata update' : 'applet installation'}…`,
    );
    if (plan.kind === 'metadata' || plan.kind === 'create') {
      const result = await session.applyFileManagement(plan);
      if (generation !== token) return;
      files = result.files;
      clearPreview();
      render();
      status(
        'File changes verified; all AlphaWord contents preserved. The recovery ZIP remains available.',
      );
    } else if (plan.kind === 'file') {
      const result = await session.writeFile(plan, progress);
      if (generation !== token) return;
      selected = result.file;
      content = result.bytes;
      files = files.map((file) => (file.index === selected.index ? selected : file));
      render();
      $('preview-title').textContent = selected.name;
      $('preview').textContent = previewText(content.subarray(0, 64000)) || '(Empty file)';
      $('preview-meta').textContent =
        `${content.length.toLocaleString()} stored bytes · replacement verified by exact readback`;
      status('File replacement verified. The recovery copy remains available below.');
    } else if (plan.kind === 'applet') {
      const result = await session.installApplet(plan, progress);
      if (generation !== token) return;
      applets = result.applets;
      renderApplets();
      status(
        `${result.applet.name} installed and verified by exact image readback. No restart was requested.`,
      );
    } else {
      const result = await session.applySettings(plan);
      if (generation !== token) return;
      settingsView = result.snapshot;
      renderSettings();
      status(
        'Settings applied and verified by readback. The prior-settings .ini remains available below.',
      );
    }
  });
$('disconnect').onclick = () =>
  operate(async () => {
    await session.transport.close();
    generation++;
    session = null;
    device = null;
    files = [];
    applets = [];
    clearSettings();
    clearPreview();
    render();
    renderApplets();
    $('device-info').hidden = true;
    $('device-label').textContent = 'No device connected';
    status('Disconnected.');
  });
navigator.usb?.addEventListener('disconnect', (event) => {
  if (event.device !== device) return;
  generation++;
  void session?.transport.close().catch(() => {});
  session = null;
  device = null;
  files = [];
  applets = [];
  clearSettings();
  clearPreview();
  render();
  renderApplets();
  $('device-info').hidden = true;
  $('device-label').textContent = 'No device connected';
  status(
    activeWrite
      ? 'Neo unplugged during a write. The device may contain partial data; no rollback was attempted. Keep the recovery copy if one was prepared.'
      : 'Neo unplugged. Reconnect to read files.',
    true,
  );
});
status(
  supported
    ? 'Connect your AlphaSmart to get started.'
    : 'WebUSB is unavailable. Open this page in a supported Chromium browser on HTTPS or localhost.',
  !supported,
);
if (!supported) $('connection-help').open = true;
controls();
