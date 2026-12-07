// A review cue only: this never chooses or moves an extent.
export function boundaryClue(current, next, tail, head) {
  if (current.end > next.start)
    return 'These candidates overlap. They may contain alternative copies of the same writing; check both before confirming.';
  if (current.end !== next.start) return '';
  const left = tail.match(/([A-Za-z]+)$/)?.[1],
    right = head.match(/^([A-Za-z]+)/)?.[1];
  if (!left || !right) return '';
  return `Possible word split: “${left.slice(-24)} | ${right.slice(0, 24)}”. These ranges touch in RAM. Check whether the text belongs together before confirming.`;
}
