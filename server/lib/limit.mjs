// So many requests a minute from one address, for each running copy of this server.
export function makeLimit(perMinute, now) {
  let minute = 0;
  let seen = new Map();
  return (who) => {
    const current = Math.floor(now() / 60_000);
    if (current !== minute) {
      minute = current;
      seen = new Map();
    }
    const count = (seen.get(who) ?? 0) + 1;
    seen.set(who, count);
    return count <= perMinute;
  };
}
