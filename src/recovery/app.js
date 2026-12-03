import { scanRAM, decodeText, hex, PROFILE } from './scan.js';
import { receiveImage } from './handoff.js';
const RAM_SIZE = PROFILE.size;
import { recoveryArchive, readRecoveryZIP, candidateStem } from './archive.js';

const $ = id => document.getElementById(id);
let storage = new Uint8Array(RAM_SIZE), received = 0, source = {}, report = null;
let busy = false, selectedKey = null, manual = [], choices = new Map();
let lastPaint = 0;
const prefix = () => storage.subarray(0, received);
const decoding = () => ({ skipHidden: !$('include-hidden').checked });
const status = (message, error = false) => { $('status').textContent = message; $('status').className = error ? 'error' : ''; };
function controls() {
  for (const id of ['image-input', 'damage']) $(id).disabled = busy;
  for (const id of ['save-raw', 'save-zip', 'inspect-range']) $(id).disabled = !received;
}
function reset(bytes, metadata) {
  storage = new Uint8Array(RAM_SIZE); storage.set(bytes); received = bytes.length; source = metadata;
  report = null; manual = []; choices = new Map(); selectedKey = null;
}
function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type })), link = document.createElement('a');
  link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function number(id, max) {
  const text = $(id).value.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(text)) throw new Error('Enter hexadecimal addresses and request fields.');
  const value = Number.parseInt(text, 16);
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('Hexadecimal value is out of range.');
  return value;
}
function chosen(c) {
  const wanted = choices.get(c.key);
  return wanted == null ? c : { ...c, end: Math.min(c.start + wanted, received) };
}
function allCandidates() { return [...(report?.candidates || []), ...manual]; }
function detail() {
  const original = allCandidates().find(c => c.key === selectedKey);
  $('detail').hidden = !original;
  if (!original) return;
  const c = chosen(original), raw = storage.subarray(c.start, c.end), decoded = decodeText(raw, decoding());
  $('candidate-title').textContent = c.name;
  $('candidate-kind').textContent = c.confidence;
  $('candidate-meta').textContent = `${hex(c.start)}–${hex(c.end)} (end exclusive) · ${raw.length.toLocaleString()} received bytes · ${decoded.gaps.length} gap(s)`;
  const select = $('length-choice'); select.replaceChildren();
  const options = [...c.lengths.map(v => ({ value: v.length, label: `${v.length.toLocaleString()} bytes · ${v.reason}` }))];
  const full = c.allocationEnd - c.start;
  if (!options.some(v => v.value === full)) options.push({ value: full, label: `${full.toLocaleString()} bytes · full allocation / candidate range; may include stale tail` });
  for (const item of options) {
    const option = document.createElement('option'); option.value = String(item.value); option.textContent = item.label;
    select.append(option);
  }
  select.value = String(choices.get(c.key) ?? (original.end - original.start));
  if (!options.some(v => String(v.value) === select.value)) select.value = String(options[0]?.value ?? 0);
  $('candidate-preview').textContent = decoded.text.slice(0, 50000) + (decoded.text.length > 50000 ? '\n[Preview shortened; download contains the whole selected range.]' : '');
  $('evidence').replaceChildren();
  for (const line of [...c.evidence, ...(!c.complete ? ['This range may change as more RAM arrives. Downloads currently contain only received bytes.'] : [])]) {
    const li = document.createElement('li'); li.textContent = line; $('evidence').append(li);
  }
  $('download-allocation').disabled = c.kind !== 'file';
}
function renderCandidates() {
  const filter = $('filter').value;
  const list = allCandidates().filter(c => filter === 'all' || c.kind === filter);
  const container = $('candidates'), scroll = container.scrollTop;
  container.replaceChildren();
  if (!list.length) {
    const p = document.createElement('p'); p.className = 'empty';
    p.textContent = received ? 'No candidates in the received bytes yet. You can inspect a custom range below.' : 'Your recovered writing will appear here.';
    container.append(p);
  }
  for (const c of list) {
    const button = document.createElement('button'); button.className = 'candidate';
    button.setAttribute('aria-pressed', String(c.key === selectedKey));
    const title = document.createElement('strong'); title.textContent = c.name;
    const info = document.createElement('small'); info.textContent = `${c.confidence} · ${hex(c.start)} · ${(c.end - c.start).toLocaleString()} bytes`;
    button.append(title, info); button.onclick = () => { selectedKey = c.key; renderCandidates(); }; container.append(button);
  }
  container.scrollTop = scroll;
  detail();
}
function analyze() {
  report = scanRAM(prefix(), { damage: $('damage').value });
  $('candidate-count').textContent = `${report.candidates.length} recovery candidates`;
  $('analysis-status').textContent = `${report.scannedBytes.toLocaleString()} file-arena bytes scanned · ${report.smallrom ? 'Measured SmallROM damage excluded from trusted fields' : 'No SmallROM damage mask applied'} · ${report.complete ? 'Full image analyzed' : 'Analysis of received prefix'}${report.omittedFragments ? ` · ${report.omittedFragments} additional fragments omitted from the list; raw RAM is retained` : ''}`;
  renderCandidates();
}
function progress(force = false) {
  const now = performance.now();
  if (!force && now - lastPaint < 250) return;
  lastPaint = now;
  $('capture-progress').value = received;
  $('byte-count').textContent = `${received.toLocaleString()} / ${RAM_SIZE.toLocaleString()} bytes · ${(received / RAM_SIZE * 100).toFixed(1)}%`;
  $('rate').textContent = received === RAM_SIZE ? 'Complete image' : `${RAM_SIZE - received} bytes not captured`;
  analyze(); controls();
}

$('image-input').onchange = async () => {
  if (busy) return;
  const file = $('image-input').files[0]; if (!file) return;
  try {
    if (file.size > 32 * 1024 * 1024) throw new Error('Image or ZIP exceeds 32 MiB.');
    busy = true; controls(); status('Opening image…');
    const data = new Uint8Array(await file.arrayBuffer());
    const zip = data[0] === 0x50 && data[1] === 0x4b && data[2] === 3 && data[3] === 4;
    const bytes = zip ? readRecoveryZIP(data) : data;
    if (!bytes.length || bytes.length > RAM_SIZE) throw new Error('Choose a raw AS3000 RAM prefix of 1–262,144 bytes starting at address zero.');
    reset(bytes, { kind: zip ? 'recovery-zip' : 'raw-file', name: file.name });
    status(`${file.name}: ${bytes.length === RAM_SIZE ? 'complete RAM image' : 'partial RAM image; missing bytes are not padded'}.`);
  } catch (error) { status(error.message, true); }
  finally { busy = false; progress(true); controls(); $('image-input').value = ''; }
};
$('damage').onchange = () => analyze();
$('filter').onchange = renderCandidates;
$('include-hidden').onchange = detail;
$('length-choice').onchange = () => { choices.set(selectedKey, Number($('length-choice').value)); detail(); };
$('save-raw').onclick = () => download(prefix().slice(), received === RAM_SIZE ? 'as3000-ram.bin' : `as3000-ram-partial-${received}.bin`);
$('save-zip').onclick = async () => {
  const image = prefix().slice(), selected = allCandidates().filter(c => c.kind !== 'manual').map(chosen);
  $('save-zip').disabled = true;
  try {
    // Selected extents are recorded in provenance; full allocations retain tails.
    const zip = await recoveryArchive(image, { source: { ...source, selectedExtents: selected.map(c => ({ key: c.key, start: c.start, end: c.end })) },
      damage: $('damage').value, manual: manual.map(chosen), ...decoding() });
    download(zip, image.length === RAM_SIZE ? 'as3000-recovery.zip' : `as3000-recovery-partial-${image.length}.zip`, 'application/zip');
  } catch (error) { status(error.message, true); }
  finally { controls(); }
};
function selected() { const c = allCandidates().find(c => c.key === selectedKey); return c && chosen(c); }
$('download-raw').onclick = () => { const c = selected(); if (c) download(storage.slice(c.start, c.end), `${candidateStem(c)}.raw`); };
$('download-text').onclick = () => { const c = selected(); if (c) download(new TextEncoder().encode(decodeText(storage.subarray(c.start, c.end), decoding()).text), `${candidateStem(c)}.txt`, 'text/plain;charset=utf-8'); };
$('download-native').onclick = () => { const c = selected(); if (c) download(decodeText(storage.subarray(c.start, c.end), decoding()).plainBytes, `${candidateStem(c)}.text8`); };
$('download-allocation').onclick = () => { const c = selected(); if (c?.kind === 'file') download(storage.slice(c.start, Math.min(c.allocationEnd, received)), `${candidateStem(c)}-allocation.raw`); };
$('inspect-range').onclick = () => {
  try {
    const start = number('range-start', received), end = number('range-end', received);
    if (end <= start) throw new Error('End must be greater than start and within the received image.');
    const key = `manual-${start}-${end}`;
    if (!manual.some(c => c.key === key)) manual.push({ key, kind: 'manual', name: `Custom range ${hex(start)}–${hex(end)}`,
      start, end, allocationEnd: end, lengths: [], confidence: 'Manual range', complete: true,
      evidence: ['User-selected byte range; no file boundary is implied.'], ...decodeText(storage.subarray(start, end)) });
    selectedKey = key; $('filter').value = 'all'; renderCandidates();
  } catch (error) { status(error.message, true); }
};
controls();
receiveImage((bytes, metadata) => {
  if (busy) return;
  reset(bytes, metadata);
  status(`Captured RAM received: ${bytes.length === RAM_SIZE ? 'complete image' : 'partial image'}. The original bytes remain available to save.`);
  progress(true);
});
