// Use local capture time, retained for subsequent downloads of the same image.
export function ramFilename(size, received, date = new Date()) {
  const stamp = [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  ]
    .map((n, i) => String(n).padStart(i ? 2 : 4, '0'))
    .join('');
  const model = size === 0x80000 ? 'neo' : '3000';
  return `alphasmart-${model}-ram-${stamp}${received === size ? '' : `-partial-${received}`}.bin`;
}
