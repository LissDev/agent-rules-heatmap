export function total(items) {
  const sum = items.reduce((total, item) => total + item, 0);
  return sum;
}
