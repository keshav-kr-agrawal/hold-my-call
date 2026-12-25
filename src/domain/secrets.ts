/** Things the agent never stores, never says, and always leaves to the account holder. */
const SECRETS: [RegExp, string][] = [
  [/\b(date of birth|birth ?date|birthday|d\.?o\.?b\.?|when were you born)\b/i, 'date of birth'],
  [/\b(o\.?t\.?p\.?|one[- ]time (?:pass(?:word|code)|code)|verification code|code we (?:just )?(?:sent|texted))\b/i, 'one-time code'],
  [/\b(pass ?word|pass ?code|pass ?phrase)\b/i, 'password'],
  [/\b(pin|p\.i\.n\.?)\b(?! code)/i, 'PIN'],
  [/\b((?:credit|debit|payment|bank)? ?card (?:number|details|digits)|digits of (?:your|the) (?:\w+ )?card|(?:credit|debit) card|cvv|cvc|expiry date)\b/i, 'card details'],
  [/\b(social security|ssn|aadhaar|aadhar|pan (?:card|number)|passport number|national insurance)\b/i, 'government ID number'],
  [/\b(security (?:question|answer|word)|mother'?s maiden|memorable (?:word|information))\b/i, 'security answer'],
];

export function secretIn(text: string): string | null {
  for (const [re, name] of SECRETS) if (re.test(text)) return name;
  return null;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Transcripts keep reference numbers but never a card number. */
export function redact(text: string): string {
  return text.replace(/\d(?:[ \-]?\d){12,18}/g, (run) => {
    const digits = run.replace(/\D/g, '');
    return luhn(digits) ? '[card number removed]' : run;
  });
}
