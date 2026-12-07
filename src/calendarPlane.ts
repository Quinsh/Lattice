export function monthInfo(z: number) {
  const first = new Date(Date.UTC(1970, z, 1));
  return {
    key: first.toISOString().slice(0, 7),
    firstColumn: first.getUTCDay(),
    days: new Date(Date.UTC(1970, z + 1, 0)).getUTCDate(),
  };
}
export function calendarPoint(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const z = (year - 1970) * 12 + month - 1;
  const slot = monthInfo(z).firstColumn + day - 1;
  return { x: slot % 7, y: Math.floor(slot / 7), z };
}
