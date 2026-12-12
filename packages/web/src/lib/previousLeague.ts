import type { FiltersData, Step } from "../state/types";

/**
 * Saved searches and regexes outlive the game data they were made with: a
 * new league's data update (filters.json) can drop modifiers, base types,
 * item properties, and the league itself. Something saved before such an
 * update still loads, minus what no longer exists, and is marked as coming
 * from a previous league. The saved record itself is never rewritten, so
 * nothing is lost if a later update brings an id back.
 */

/** Trade's permanent leagues: the ones still there after every league ends. */
const PERMANENT_LEAGUES = new Set(["Standard", "Hardcore"]);

/**
 * The temporary leagues (challenge and event, softcore and hardcore) the
 * current data was built for. Saved entries are stamped with these, which
 * is what tells a later league's app that they're from before its data.
 */
export function currentDataLeagues(data: Pick<FiltersData, "leagues">): string[] {
  return data.leagues.map((l) => l.id).filter((id) => !PERMANENT_LEAGUES.has(id));
}

/**
 * Whether an entry stamped with `dataLeagues` was saved against an earlier
 * league's data: none of the leagues it was saved during are still running.
 * An event ending while its main league goes on doesn't count. An entry
 * with no stamp predates stamping, which shipped with the Conquerors of
 * Wraeclast data, so it was saved against older data.
 */
export function isFromPreviousLeague(dataLeagues: string[] | undefined, data: Pick<FiltersData, "leagues">): boolean {
  if (!dataLeagues) return true;
  const current = currentDataLeagues(data);
  if (dataLeagues.length === 0) return current.length > 0;
  return !dataLeagues.some((id) => current.includes(id));
}

/** The league to search in place of `league`: itself while trade lists it, else the current league of the same kind (hardcore or not). */
export function leagueForCurrentData(league: string, data: Pick<FiltersData, "leagues">): string {
  const ids = data.leagues.map((l) => l.id);
  if (ids.includes(league)) return league;
  const isHardcore = /^HC\b|hardcore/i.test(league);
  const sameKind = ids.find((id) => !PERMANENT_LEAGUES.has(id) && /^HC\b/i.test(id) === isHardcore);
  return sameKind ?? (isHardcore ? "Hardcore" : "Standard");
}

export type LeftOutKind = "category" | "modifier" | "baseType" | "property";

/** One step the current data has no counterpart for. */
export interface LeftOutStep {
  kind: LeftOutKind;
  /** The id (or base type name) as saved. */
  id: string;
}

/**
 * The steps that still mean something in the current data, in their saved
 * order, plus what was left out. A modifier, base type, or item property the
 * trade site no longer knows would make it reject the whole search, so
 * those are dropped rather than sent. Filter groups (statSection) carry no
 * data ids and always stay.
 */
export function stepsForCurrentData(steps: Step[], data: FiltersData): { steps: Step[]; leftOut: LeftOutStep[] } {
  const categoryIds = new Set(data.categories.map((c) => c.id));
  const statIds = new Set(data.stats.map((s) => s.id));
  const baseTypes = new Set(Object.values(data.itemNamesByCategory).flat());
  const kept: Step[] = [];
  const leftOut: LeftOutStep[] = [];
  for (const step of steps) {
    const missing = missingReference(step, data, categoryIds, statIds, baseTypes);
    if (missing) leftOut.push(missing);
    else kept.push(step);
  }
  return { steps: kept, leftOut };
}

function missingReference(
  step: Step,
  data: FiltersData,
  categoryIds: Set<string>,
  statIds: Set<string>,
  baseTypes: Set<string>,
): LeftOutStep | undefined {
  switch (step.kind) {
    case "category":
      return categoryIds.has(step.categoryId) ? undefined : { kind: "category", id: step.categoryId };
    case "stat":
      return statIds.has(step.statId) ? undefined : { kind: "modifier", id: step.statId };
    case "itemName":
      return baseTypes.has(step.name) ? undefined : { kind: "baseType", id: step.name };
    case "misc": {
      const def = (data[step.group] ?? []).find((d) => d.id === step.filterId);
      // A choice-type property whose saved choice is gone counts as gone too.
      const optionGone = !!def && "options" in def && "option" in step.value && !def.options.some((o) => o.id === (step.value as { option: string }).option);
      return def && !optionGone ? undefined : { kind: "property", id: step.filterId };
    }
    case "statSection":
      return undefined;
  }
}

/** A saved trade query (has a league) or regex (doesn't), as loaded against the current data. */
export function snapshotForCurrentData<T extends { steps: Step[]; league?: string }>(snapshot: T, data: FiltersData): T {
  return {
    ...snapshot,
    steps: stepsForCurrentData(snapshot.steps, data).steps,
    ...(snapshot.league !== undefined ? { league: leagueForCurrentData(snapshot.league, data) } : {}),
  };
}

const LEFT_OUT_NOUN: Record<LeftOutKind, [singular: string, plural: string]> = {
  category: ["item type", "item types"],
  modifier: ["modifier", "modifiers"],
  baseType: ["base type", "base types"],
  property: ["item property", "item properties"],
};

/** What a saved entry is, and what loading it changes, against the current data. */
export interface SavedEntryCheck {
  previousLeague: boolean;
  /** One sentence each, e.g. "2 modifiers no longer exist and are left out". Empty when it loads unchanged. */
  changes: string[];
}

export function checkSavedEntry(
  entry: { steps: Step[]; league?: string; dataLeagues?: string[] },
  data: FiltersData,
): SavedEntryCheck {
  const changes: string[] = [];
  const { leftOut } = stepsForCurrentData(entry.steps, data);
  const counts = new Map<LeftOutKind, number>();
  for (const l of leftOut) counts.set(l.kind, (counts.get(l.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => `${n} ${LEFT_OUT_NOUN[kind][n === 1 ? 0 : 1]}`);
  if (parts.length > 0) {
    const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
    changes.push(`${list} no longer ${leftOut.length === 1 ? "exists and is" : "exist and are"} left out`);
  }
  if (entry.league !== undefined) {
    const league = leagueForCurrentData(entry.league, data);
    if (league !== entry.league) changes.push(`${entry.league} has ended, so it searches ${league} instead`);
  }
  return { previousLeague: isFromPreviousLeague(entry.dataLeagues, data), changes };
}
