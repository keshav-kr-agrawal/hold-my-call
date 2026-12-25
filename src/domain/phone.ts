import { parsePhoneNumberFromString, findPhoneNumbersInText, type CountryCode } from 'libphonenumber-js';
import { timezones } from 'libphonenumber-geo-carrier';

const WORDS: Record<string, string> = {
  zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9',
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const TEENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };

/** "four one five, double five five oh one hundred" to "415, 5550100". Other words pass through. */
export function spokenDigits(text: string): string {
  const tokens = text.split(/(\s+|[,.;]|-)/).filter((t) => t !== '');
  const out: string[] = [];
  let repeat = 1;
  const push = (d: string) => { out.push(d.repeat(repeat)); repeat = 1; };
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!.toLowerCase();
    const nextWord = tokens.slice(i + 1).find((t) => t.trim() && !/^[-,.;]$/.test(t))?.toLowerCase();
    const nextIsDigit = !!nextWord && (nextWord in WORDS || /^\d+$/.test(nextWord));
    if ((w === 'double' || w === 'triple') && nextIsDigit) { repeat = w === 'double' ? 2 : 3; continue; }
    if (w === 'oh' && !nextIsDigit && !/\d$/.test(out.join('').trimEnd())) { out.push(tokens[i]!); continue; }
    if (w in WORDS) push(WORDS[w]!);
    else if (w in TEENS) push(String(TEENS[w]));
    else if (w in TENS) {
      const unit = nextWord && nextWord in WORDS && nextWord !== 'zero' && nextWord !== 'oh' ? Number(WORDS[nextWord]) : 0;
      push(String(TENS[w]! + unit));
      if (unit) while (tokens[i + 1] !== undefined) { i++; if (tokens[i]!.toLowerCase() === nextWord) break; }
    } else if (w === 'hundred' && /\d$/.test(out.join('').trimEnd())) out.push('00');
    else if (w === 'plus' && nextIsDigit) out.push('+');
    else out.push(tokens[i]!);
  }
  // join runs of digits that were only separated by spaces, commas or hyphens
  return out.join('').replace(/(?<=\d)[\s,\-]+(?=\d)/g, '').replace(/\+\s+(?=\d)/g, '+');
}

export function findPhone(text: string, country: string): string | null {
  const joined = spokenDigits(text);
  for (const source of [joined, text]) {
    const hit = findPhoneNumbersInText(source, country as CountryCode)[0];
    if (hit) return hit.number.number;
    for (const run of source.match(/\+?\d{8,15}/g) ?? []) {
      const p = parsePhoneNumberFromString(run, country as CountryCode) ?? undefined;
      if (p?.isPossible()) return p.number;
    }
  }
  return null;
}

/** "+14155550100" to "4 1 5, 5 5 5, 0 1 0 0", which speech synthesis reads clearly. */
export function sayPhone(e164: string): string {
  const p = parsePhoneNumberFromString(e164);
  const national = p?.countryCallingCode === '1' ? p.nationalNumber : e164.slice(1);
  const groups = national.length === 10
    ? [national.slice(0, 3), national.slice(3, 6), national.slice(6)]
    : national.match(/.{1,4}/g) ?? [national];
  return groups.map((g) => g.split('').join(' ')).join(', ');
}
export const sayCode = (s: string): string => s.toUpperCase().split('').filter((c) => /[A-Z0-9]/.test(c)).join(' ');

export function showPhone(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}
export const maskPhone = (e164: string): string => `${e164.slice(0, 3)}${'•'.repeat(Math.max(0, e164.length - 7))}${e164.slice(-4)}`;

/** Local hours in every timezone the number could belong to. */
export async function localHours(e164: string, at: Date): Promise<number[]> {
  const parsed = parsePhoneNumberFromString(e164);
  const zones = parsed ? await timezones(parsed as any).catch(() => null) : null;
  return (zones ?? []).flatMap((timeZone) => {
    try {
      return [Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone }).format(at))];
    } catch { return []; }
  });
}

/** The one timezone a number belongs to. UTC when it could be several, because a wrong local time is worse than none. */
export async function zoneOf(e164: string): Promise<string> {
  const parsed = parsePhoneNumberFromString(e164);
  const zones = parsed ? await timezones(parsed as any).catch(() => null) : null;
  return zones?.length === 1 ? zones[0]! : 'UTC';
}
