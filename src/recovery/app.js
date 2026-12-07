import { resolveProfile, detectProfile } from './profiles.js';
import { ramFilename } from './filename.js';
import { boundaryClue } from './review.js';
import { scanRAM, decodeText, hex, PROFILE } from './scan.js';
import { receiveImage } from './handoff.js';
let pendingImage = null;
let activeProfile = PROFILE,
  RAM_SIZE = PROFILE.size;
const MAX_SIZE = 0x80000;
import { candidateStem } from './archive.js';

const $ = (id) => document.getElementById(id);
let storage = new Uint8Array(MAX_SIZE),
  received = 0,
  source = {},
  report = null;
let busy = false,
  selectedKey = null,
  manual = [],
  choices = new Map();
let lastPaint = 0,
  imageDate = new Date(),
  finished = false;
let reviews = new Map(),
  ranges = new Map();
const prefix = () => storage.subarray(0, received);
const decoding = () => ({
  skipHidden: !$('include-hidden').checked,
  glyphProfile: $('glyph-profile').value || 'annotate',
  includeForms: $('include-forms').checked,
  encoding: activeProfile.encoding,
});
const status = (message, error = false) => {
  $('status').textContent = message;
  $('status').className = error ? 'error' : '';
  if (error) $('recovery-help').open = true;
};
function controls() {
  for (const id of ['image-input', 'damage']) $(id).disabled = busy;
  for (const id of ['save-raw', 'inspect-range']) $(id).disabled = !received;
}
function openImage(bytes, metadata) {
  pendingImage = [bytes, metadata];
  let selection;
  try {
    const key = $('image-profile').value || 'auto';
    if (key === 'auto') selection = detectProfile(bytes, { ramSizeHint: metadata?.ramSize });
    else {
      const profile = resolveProfile(bytes, key);
      selection = { profile, evidence: 'Manual override: ' + profile.name + '.' };
    }
  } catch (error) {
    $('walker').hidden = true;
    $('open-image').hidden = false;
    $('profile-options').open = true;
    $('profile-status').textContent =
      'Automatic detection needs your help. Your image is retained; choose an override to continue.';
    throw error;
  }
  activeProfile = selection.profile;
  RAM_SIZE = activeProfile.size;
  $('profile-status').textContent = selection.evidence;
  reset(bytes, metadata);
  pendingImage = null;
}
function reset(bytes, metadata) {
  storage = new Uint8Array(MAX_SIZE);
  storage.set(bytes);
  received = bytes.length;
  source = metadata;
  report = null;
  manual = [];
  choices = new Map();
  selectedKey = null;
  reviews = new Map();
  ranges = new Map();
  finished = false;
  imageDate = new Date();
  $('open-image').hidden = true;
  $('walker').hidden = false;
}
function download(bytes, name, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type })),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function number(id, max) {
  const text = $(id).value.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(text))
    throw new Error('Enter hexadecimal addresses and request fields.');
  const value = Number.parseInt(text, 16);
  if (!Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error('Hexadecimal value is out of range.');
  return value;
}
function chosen(c) {
  const wanted = choices.get(c.key);
  return ranges.has(c.key)
    ? { ...c, ...ranges.get(c.key) }
    : wanted == null
      ? c
      : { ...c, end: Math.min(c.start + wanted, received) };
}
function allCandidates() {
  return [...(report?.candidates || []), ...manual];
}
function detail() {
  const original = allCandidates().find((c) => c.key === selectedKey);
  $('detail').hidden = !original || finished;
  reviewControls();
  if (!original) return;
  const c = chosen(original),
    raw = storage.subarray(c.start, c.end),
    decoded = decodeText(raw, decoding());
  $('candidate-title').textContent = c.name;
  $('review-start').value = c.start.toString(16);
  $('review-end').value = c.end.toString(16);
  const following = walkCandidates()[walkCandidates().findIndex((v) => v.key === c.key) + 1];
  const next = following && chosen(following);
  $('share-boundary').disabled = !next || c.end >= next.end;
  const tail = decoded.text.slice(-180),
    head = next
      ? decodeText(storage.subarray(next.start, next.end), decoding()).text.slice(0, 180)
      : '';
  $('boundary-before').textContent = tail || '(No decoded text)';
  $('boundary-after').textContent = next ? head || '(No decoded text)' : '(Last candidate)';
  const clue = next ? boundaryClue(c, next, tail, head) : '';
  $('boundary-hint').hidden = !clue;
  $('boundary-hint').textContent = clue;
  $('candidate-kind').textContent = c.confidence;
  $('candidate-meta').textContent =
    `${hex(c.start)}–${hex(c.end)} (end exclusive) · ${raw.length.toLocaleString()} stored bytes · ${decoded.decodedBytes.toLocaleString()} decoded native text bytes · ${decoded.gapBytes.toLocaleString()} gap bytes excluded`;
  const select = $('length-choice');
  select.replaceChildren();
  const options = [
    ...c.lengths.map((v) => ({
      value: v.length,
      label: `${v.length.toLocaleString()} stored bytes · ${v.reason}`,
    })),
  ];
  const full = c.allocationEnd - c.start;
  if (!options.some((v) => v.value === full))
    options.push({
      value: full,
      label: `${full.toLocaleString()} bytes · full allocation / candidate range; may include stale tail`,
    });
  if (ranges.has(c.key))
    options.push({
      value: c.end - c.start,
      label: `${(c.end - c.start).toLocaleString()} stored bytes · your selected boundaries`,
    });
  for (const item of options) {
    const option = document.createElement('option');
    option.value = String(item.value);
    option.textContent = item.label;
    select.append(option);
  }
  select.value = String(
    ranges.has(c.key) ? c.end - c.start : (choices.get(c.key) ?? original.end - original.start),
  );
  if (!options.some((v) => String(v.value) === select.value))
    select.value = String(options[0]?.value ?? 0);
  $('candidate-preview').textContent =
    decoded.text.slice(0, 50000) +
    (decoded.text.length > 50000
      ? '\n[Preview shortened; download contains the whole selected range.]'
      : '');
  $('evidence').replaceChildren();
  for (const line of [
    ...decoded.contentWarnings,
    ...c.evidence,
    ...(!c.complete
      ? [
          'This range may change as more RAM arrives. Downloads currently contain only received bytes.',
        ]
      : []),
  ]) {
    const li = document.createElement('li');
    li.textContent = line;
    $('evidence').append(li);
  }
  $('download-allocation').disabled = c.kind !== 'file';
}
function renderCandidates() {
  if (!selectedKey && !finished) selectedKey = walkCandidates()[0]?.key ?? null;
  const filter = $('filter').value;
  const list = allCandidates().filter((c) => filter === 'all' || c.kind === filter);
  const container = $('candidates'),
    scroll = container.scrollTop;
  container.replaceChildren();
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = received
      ? 'No candidates in the received bytes yet. You can inspect a custom range below.'
      : 'Your recovered writing will appear here.';
    container.append(p);
  }
  for (const c of list) {
    const button = document.createElement('button');
    button.className = 'candidate';
    button.setAttribute('aria-pressed', String(c.key === selectedKey));
    const title = document.createElement('strong');
    title.textContent = c.name;
    const info = document.createElement('small');
    info.textContent = `${c.confidence} · ${hex(c.start)} · ${(c.end - c.start).toLocaleString()} stored bytes · ${c.decodedBytes.toLocaleString()} decoded text bytes`;
    button.append(title, info);
    button.onclick = () => {
      selectedKey = c.key;
      finished = false;
      renderCandidates();
    };
    container.append(button);
  }
  container.scrollTop = scroll;
  detail();
}
function analyze() {
  report = scanRAM(prefix(), {
    damage: $('damage').value,
    profile: activeProfile.key,
    ...decoding(),
  });
  const suspect = report.candidates.filter(
    (c) => c.kind === 'file' && c.contentWarnings.length,
  ).length;
  $('candidate-count').textContent = `${report.candidates.length} recovery candidates`;
  $('analysis-status').textContent =
    `${report.scannedBytes.toLocaleString()} file-arena bytes scanned · ${report.damageApplied ? 'Conservative SmallROM workspace mask applied' : 'No SmallROM damage mask applied'} · ${report.complete ? 'Full image analyzed' : 'Analysis of received prefix'}${suspect ? ` · ${suspect} file(s) contain NUL glyph bytes without readable ASCII; verify the original load/readback` : ''}${report.omittedFragments ? ` · ${report.omittedFragments} additional fragments omitted from the list; raw RAM is retained` : ''}`;
  if (received && !report.candidates.length) $('recovery-help').open = true;
  renderCandidates();
}
function progress(force = false) {
  const now = performance.now();
  if (!force && now - lastPaint < 250) return;
  lastPaint = now;
  $('capture-progress').max = RAM_SIZE;
  $('capture-progress').value = received;
  $('byte-count').textContent =
    `${received.toLocaleString()} / ${RAM_SIZE.toLocaleString()} bytes · ${((received / RAM_SIZE) * 100).toFixed(1)}%`;
  $('rate').textContent =
    received === RAM_SIZE ? 'Complete image' : `${RAM_SIZE - received} bytes not captured`;
  analyze();
  controls();
}

function walkCandidates() {
  return allCandidates().sort((a, b) => a.start - b.start || a.end - b.end);
}
function reviewControls() {
  const list = walkCandidates(),
    index = list.findIndex((c) => c.key === selectedKey);
  $('review-progress').textContent = list.length
    ? finished
      ? 'Review complete'
      : `File or fragment ${index + 1} of ${list.length}`
    : 'No writing found';
  $('review-state').textContent =
    reviews.get(selectedKey) === 'confirmed'
      ? 'You confirmed these boundaries.'
      : 'Check the beginning and ending before confirming.';
  $('review-back').disabled = !list.length || (!finished && index <= 0);
  $('review-skip').disabled = $('review-confirm').disabled = !list.length || finished;
  $('review-complete').hidden = !finished;
  $('review-summary').textContent =
    `${[...reviews.values()].filter((v) => v === 'confirmed').length} confirmed · ${list.length - [...reviews.values()].filter((v) => v === 'confirmed').length} still available to review.`;
}
function advance(decision) {
  if (!selectedKey || finished) return;
  reviews.set(selectedKey, decision);
  const list = walkCandidates(),
    index = list.findIndex((c) => c.key === selectedKey);
  if (index + 1 < list.length) selectedKey = list[index + 1].key;
  else finished = true;
  renderCandidates();
}
$('review-confirm').onclick = () => advance('confirmed');
$('review-skip').onclick = () => advance('skipped');
$('review-back').onclick = () => {
  const list = walkCandidates(),
    i = list.findIndex((c) => c.key === selectedKey);
  selectedKey = list[finished ? list.length - 1 : Math.max(0, i - 1)]?.key;
  finished = false;
  renderCandidates();
};
$('review-restart').onclick = () => {
  finished = false;
  selectedKey = walkCandidates()[0]?.key;
  renderCandidates();
};
$('share-boundary').onclick = () => {
  const list = walkCandidates(),
    i = list.findIndex((c) => c.key === selectedKey);
  const current = selected(),
    next = list[i + 1] && chosen(list[i + 1]);
  if (!next || current.end >= next.end) return;
  ranges.set(next.key, { start: current.end, end: next.end });
  reviews.delete(next.key);
  detail();
  status('Next file now starts at this file’s end. Review both files before confirming.');
};
$('apply-boundary').onclick = () => {
  try {
    const start = number('review-start', received),
      end = number('review-end', received);
    if (end <= start) throw new Error('End must be after start and within the captured image.');
    ranges.set(selectedKey, { start, end });
    reviews.delete(selectedKey);
    detail();
    status('Selected boundaries updated. Review them before confirming.');
  } catch (error) {
    status(error.message, true);
  }
};

$('image-input').onchange = async () => {
  if (busy) return;
  const file = $('image-input').files[0];
  if (!file) return;
  try {
    if (file.size > MAX_SIZE)
      throw new Error('Choose a raw RAM image of 1–524,288 bytes starting at address zero.');
    busy = true;
    controls();
    status('Opening image…');
    const data = new Uint8Array(await file.arrayBuffer());
    if (data[0] === 0x50 && data[1] === 0x4b && data[2] === 3 && data[3] === 4)
      throw new Error('Choose the raw BIN backup, not a ZIP archive.');
    const bytes = data;
    if (!bytes.length || bytes.length > MAX_SIZE)
      throw new Error('Choose a raw RAM image of 1–524,288 bytes starting at address zero.');
    openImage(bytes, { kind: 'raw-file', name: file.name });
    status(
      `${file.name}: ${bytes.length === RAM_SIZE ? 'complete RAM image' : 'partial RAM image; missing bytes are not padded'}.`,
    );
  } catch (error) {
    status(error.message, true);
  } finally {
    busy = false;
    progress(true);
    controls();
    $('image-input').value = '';
  }
};
$('image-profile').onchange = () => {
  if (pendingImage) {
    try {
      openImage(...pendingImage);
      status('Image ready. Review the recovered writing.');
      progress(true);
    } catch (error) {
      status(error.message, true);
    }
    return;
  }
  if (!received) return;
  try {
    openImage(prefix().slice(), source);
    progress(true);
  } catch (error) {
    status(error.message, true);
  }
};
$('change-image').onclick = () => {
  $('open-image').hidden = false;
};
$('damage').onchange = () => {
  reviews.clear();
  finished = false;
  analyze();
};
$('filter').onchange = renderCandidates;
$('include-hidden').onchange = analyze;
$('include-forms').onchange = analyze;
$('glyph-profile').onchange = analyze;
$('length-choice').onchange = () => {
  ranges.delete(selectedKey);
  reviews.delete(selectedKey);
  choices.set(selectedKey, Number($('length-choice').value));
  detail();
};
$('save-raw').onclick = () =>
  download(prefix().slice(), ramFilename(RAM_SIZE, received, imageDate));
function selected() {
  const c = allCandidates().find((c) => c.key === selectedKey);
  return c && chosen(c);
}
$('download-raw').onclick = () => {
  const c = selected();
  if (c) download(storage.slice(c.start, c.end), `${candidateStem(c)}.raw`);
};
$('download-text').onclick = () => {
  const c = selected();
  if (c)
    download(
      new TextEncoder().encode(decodeText(storage.subarray(c.start, c.end), decoding()).text),
      `${candidateStem(c)}.txt`,
      'text/plain;charset=utf-8',
    );
};
$('download-native').onclick = () => {
  const c = selected();
  if (c)
    download(
      decodeText(storage.subarray(c.start, c.end), decoding()).plainBytes,
      `${candidateStem(c)}.text8`,
    );
};
$('download-allocation').onclick = () => {
  const c = selected();
  if (c?.kind === 'file')
    download(
      storage.slice(c.start, Math.min(c.allocationEnd, received)),
      `${candidateStem(c)}-allocation.raw`,
    );
};
$('inspect-range').onclick = () => {
  try {
    const start = number('range-start', received),
      end = number('range-end', received);
    if (end <= start)
      throw new Error('End must be greater than start and within the received image.');
    const key = `manual-${start}-${end}`;
    if (!manual.some((c) => c.key === key))
      manual.push({
        key,
        kind: 'manual',
        name: `Custom range ${hex(start)}–${hex(end)}`,
        start,
        end,
        allocationEnd: end,
        lengths: [],
        confidence: 'Manual range',
        complete: true,
        evidence: ['User-selected byte range; no file boundary is implied.'],
        ...decodeText(storage.subarray(start, end), decoding()),
      });
    selectedKey = key;
    finished = false;
    $('filter').value = 'all';
    renderCandidates();
  } catch (error) {
    status(error.message, true);
  }
};
controls();
receiveImage((bytes, metadata) => {
  if (busy) return;
  try {
    openImage(bytes, metadata);
  } catch (error) {
    status(`${error.message} Choose an override to continue.`, true);
    return;
  }
  status(
    `Captured RAM received: ${bytes.length === RAM_SIZE ? 'complete image' : 'partial image'}. The original bytes remain available to save.`,
  );
  progress(true);
});
