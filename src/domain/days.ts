/** A calendar day somewhere. w is the weekday, 0 for Sunday. */
export interface Day { y: number; m: number; d: number; w: number }

export function partsIn(at: Date, zone: string): Day {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  const [y, m, d] = [p.year!, p.month!, p.day!];
  return { y, m, d, w: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

/** The last second of that day in that timezone. */
export function onDay(day: { y: number; m: number; d: number }, zone: string): Date {
  const wall = Date.UTC(day.y, day.m - 1, day.d, 23, 59, 59);
  const offset = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
  };
  // Twice, because the clocks may change between now and then.
  const first = wall - offset(wall);
  return new Date(wall - offset(first));
}

/** "Thursday, December 25" */
export const sayDay = (at: Date, zone: string): string => new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' }).format(at);
