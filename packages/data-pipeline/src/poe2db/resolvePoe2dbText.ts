import { resolveTradeStatId, type TradeStatIndex } from "../matchStatIds.js";

type TradeStat = NonNullable<ReturnType<typeof resolveTradeStatId>>;

/** A roll range as poe2db renders it: "(5—8)" with an em dash, or "(-10—10)". */
const RANGE_RE = /\((-?\d+(?:\.\d+)?)\s*[—–-]\s*(-?\d+(?:\.\d+)?)\)/g;
/** A bare number that isn't part of a word, a range, or a "#" already. */
const NUMBER_RE = /(?<![\w.#])-?\d+(?:\.\d+)?(?![\d.])/g;

interface Candidate {
  text: string;
  /**
   * The one value this text's single "#" stands for, as a [min, max] roll
   * range — undefined when the text has several "#" (e.g. "Adds # to #
   * Physical Damage") or the value couldn't be pinned to one spot.
   */
  value?: [number, number];
}

function span(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a];
}

/**
 * poe2db wording that trade lists differently, beyond what the generic
 * variants below can bridge. Keyed by the exact poe2db line.
 */
const TRADE_WORDING: Record<string, string> = {
  // Perfect Essence mod; trade's stat reads "Bears the Mark of the Abyssal Lord".
  "Mark of the Abyssal Lord": "Bears the Mark of the Abyssal Lord",
};

/** Every non-empty, non-full subset of `n` positions (n <= 4), smallest first. */
function partialSubsets(n: number): number[][] {
  if (n > 4) return [];
  const subsets: number[][] = [];
  for (let mask = 1; mask < (1 << n) - 1; mask++) {
    subsets.push([...Array(n).keys()].filter((i) => mask & (1 << i)));
  }
  return subsets.sort((a, b) => a.length - b.length);
}

/**
 * Trade words a stat the way the game renders it for a value of 1 — "Attacks
 * Chain an additional time", "Grenade Skills have +# Cooldown Use",
 * "# metre to Dodge Roll distance" — while poe2db shows the rolled value's
 * own wording ("1 additional times", "+2 Cooldown Uses", "(0.1—0.2) metres").
 * Yields "1 additional" read as "an additional", and each plural word made
 * singular in turn.
 */
function singularVariants(text: string): string[] {
  const article = text.replace(/\b1 additional\b/g, "an additional");
  const out = article !== text ? [article] : [];
  for (const m of article.matchAll(/\b([A-Za-z]{3,})s\b/g)) {
    out.push(article.slice(0, m.index) + m[1] + article.slice(m.index! + m[0].length));
  }
  return out;
}

/**
 * The texts a poe2db display line might be listed under on trade, most
 * literal first. Trade writes every rolled value as "#", but keeps genuine
 * constants ("within 2 metres", "Every 4 seconds") as digits, and a fixed
 * roll shows no range at all ("+1 to Level of all Minion Skills"). So:
 * ranges only, then every number, then each lone number on its own. Each
 * also with the "+" in front of a "#" dropped (trade keeps it in some
 * texts, "+# to Level of all Galvanic Rounds Skills", and not in others),
 * then in the singular (see singularVariants), and finally with "reduced"
 * read as "increased": trade often lists only the "increased" stat and
 * stores a reduction as a negative value.
 */
function candidates(line: string): Candidate[] {
  const base = (TRADE_WORDING[line] ?? line).replace(/\s+/g, " ").trim();
  const ranges = [...base.matchAll(RANGE_RE)];
  const rangesOnly = base.replace(RANGE_RE, "#");
  const bareNumbers = [...rangesOnly.matchAll(NUMBER_RE)];

  const primary: Candidate[] = [];
  primary.push({
    text: rangesOnly,
    value: ranges.length === 1 ? span(Number(ranges[0][1]), Number(ranges[0][2])) : undefined,
  });
  if (bareNumbers.length > 0) {
    const tokenCount = ranges.length + bareNumbers.length;
    const onlyValue =
      tokenCount !== 1
        ? undefined
        : ranges.length === 1
          ? span(Number(ranges[0][1]), Number(ranges[0][2]))
          : span(Number(bareNumbers[0][0]), Number(bareNumbers[0][0]));
    primary.push({ text: rangesOnly.replace(NUMBER_RE, "#"), value: onlyValue });
    // Some numbers rolled, the rest constants ("2 to 4 Fire Thorns damage
    // per 100 maximum Life" is "# to # ... per 100 ..." on trade).
    for (const subset of partialSubsets(bareNumbers.length)) {
      let text = rangesOnly;
      for (const i of [...subset].reverse()) {
        const m = bareNumbers[i];
        text = text.slice(0, m.index) + "#" + text.slice(m.index! + m[0].length);
      }
      const n = Number(bareNumbers[subset[0]][0]);
      primary.push({ text, value: ranges.length === 0 && subset.length === 1 ? span(n, n) : undefined });
    }
  }

  const withPlusVariants = primary.flatMap((c) => [c, { ...c, text: c.text.replace(/\+(?=#)/g, "") }]);
  const singular = withPlusVariants.flatMap((c) =>
    singularVariants(c.text).map((text) => ({ text, value: text.includes("#") ? c.value : undefined })),
  );
  const swapped = withPlusVariants
    .filter((c) => /\breduced\b/.test(c.text))
    .map((c) => ({
      text: c.text.replace(/\breduced\b/, "increased"),
      value: c.value ? span(-c.value[1], -c.value[0]) : undefined,
    }));

  const seen = new Set<string>();
  return [...withPlusVariants, ...singular, ...swapped].filter((c) =>
    seen.has(c.text) ? false : (seen.add(c.text), true),
  );
}

/**
 * The only explicit trade stats split into a plain and a "(Local)" twin.
 * poe2db's display text doesn't say which one a mod is, so it's decided by
 * item class: a weapon's own Accuracy/Attack Speed, an armour piece's own
 * defences. The same text on a ring, gloves or a quiver is the global stat.
 */
const WEAPON_LOCAL_TEXTS = new Set(["# to Accuracy Rating", "#% increased Attack Speed"]);
const DEFENCE_LOCAL_TEXTS = new Set([
  "# to Armour",
  "#% increased Armour",
  "# to Evasion Rating",
  "#% increased Evasion Rating",
  "# to maximum Energy Shield",
  "#% increased Block chance",
]);

export type LocalityRule = (text: string) => boolean;

export function localityRuleFor(isWeaponClass: boolean, isArmourClass: boolean): LocalityRule {
  return (text) => {
    const plain = text.replace(/\+(?=#)/g, "");
    return (isWeaponClass && WEAPON_LOCAL_TEXTS.has(plain)) || (isArmourClass && DEFENCE_LOCAL_TEXTS.has(plain));
  };
}

export interface ResolvedLine {
  /** The display text that matched (one line, or several joined). */
  text: string;
  stat: TradeStat;
  value?: [number, number];
}

const BUCKETS = ["explicit", "implicit"];

function resolveLine(index: TradeStatIndex, line: string, isLocal: LocalityRule): ResolvedLine | undefined {
  for (const c of candidates(line)) {
    const stat = resolveTradeStatId(index, BUCKETS, c.text, isLocal(c.text));
    if (stat) return { text: line, stat, value: c.value };
  }
  return undefined;
}

/**
 * Resolves one poe2db mod to the trade stat(s) it grants. A single stat can
 * itself span two display lines ("Ignites you inflict spread to other
 * Enemies that / stay within 1.5 metres for 0.5 seconds"), so the whole text
 * is tried first, then each line, then any two neighbouring lines still
 * unmatched, joined.
 */
export function resolvePoe2dbMod(
  index: TradeStatIndex,
  lines: string[],
  isLocal: LocalityRule,
): { resolved: ResolvedLine[]; unmatched: string[] } {
  if (lines.length > 1) {
    const whole = resolveLine(index, lines.join(" "), isLocal);
    if (whole) return { resolved: [whole], unmatched: [] };
  }
  const perLine: (ResolvedLine | "joined" | undefined)[] = lines.map((l) => resolveLine(index, l, isLocal));
  for (let i = 0; i + 1 < lines.length; i++) {
    if (perLine[i] !== undefined || perLine[i + 1] !== undefined) continue;
    const pair = resolveLine(index, `${lines[i]} ${lines[i + 1]}`, isLocal);
    if (pair) {
      perLine[i] = pair;
      perLine[i + 1] = "joined";
    }
  }
  return {
    resolved: perLine.filter((r): r is ResolvedLine => typeof r === "object"),
    unmatched: lines.filter((_, i) => perLine[i] === undefined),
  };
}
