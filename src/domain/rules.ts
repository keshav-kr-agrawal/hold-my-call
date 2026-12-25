/**
 * "Don't say I'm moving." A rule like that is kept by code, not left to a model: words the customer
 * asked to keep back never reach a sentence spoken to the business.
 */
const KEEP_BACK = /\b(?:say(?:ing)?|mention(?:ing)?|tell(?:ing)?|reveal(?:ing)?|bring(?:ing)? up|discuss(?:ing)?|talk(?:ing)? about|admit(?:ting)?|disclos(?:e|ing)|let(?:ting)? (?:them|on|slip))\b(.*)/i;
const COMMON = new Set(['that', 'them', 'they', 'this', 'what', 'have', 'been', 'with', 'your', 'about', 'anything', 'want', 'will', 'know', 'would', 'like', 'ever', 'please', 'anyone', 'from', 'their', 'when', 'were', 'there', 'call', 'calling', 'reason', 'because', 'just', 'thing', 'things', 'something', 'also', 'mine', 'need']);
const stem = (w: string) => w.replace(/(?:ing|ed|es|s|e)$/, '');
const stems = (text: string) => (text.toLowerCase().replace(/[’]/g, "'").match(/[a-z][a-z']+/g) ?? []).filter((w) => w.length > 3 && !w.includes("'") && !COMMON.has(w)).map(stem);

/** The words, by their stems, that the customer's rules keep back. */
const keptBack = (rules: string[]) => new Set(rules.flatMap((r) => stems(KEEP_BACK.exec(r)?.[1] ?? '')));

export const breaksRule = (line: string, rules: string[]): boolean => {
  const back = keptBack(rules);
  return back.size > 0 && stems(line).some((s) => back.has(s));
};

/** The errand without the parts a rule keeps back. Null when nothing is left that may be said. */
export function mayTell(need: string, rules: string[]): string | null {
  if (!breaksRule(need, rules)) return need;
  const parts = need.split(/((?:\s*[,;.]\s*(?:(?:and|but|so) )?|\s+)(?:because|since|as|so|due to|now that|but|and)\s+|\s*[;.,]\s+)/i);
  if (breaksRule(parts[0]!, rules)) return null;
  let out = parts[0]!;
  for (let i = 1; i < parts.length; i += 2) if (parts[i + 1] && !breaksRule(parts[i + 1]!, rules)) out += parts[i]! + parts[i + 1]!;
  return out.trim();
}
