import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizePoe2dbText } from "./normalizePoe2dbText.js";
import { resolveTradeStatId, type TradeStatIndex } from "../matchStatIds.js";
import { POE2DB_MOD_PAGES } from "./modPages.js";
import type { Poe2dbPageFile } from "../types.js";

/**
 * Confirmed by directly comparing scraped output (Ring vs Belt pages): the
 * "breach_minion"/"breach_caster"/"breach_otherworldly" pools ("Genesis
 * Tree"/"Otherworldly" mods) are properly curated per item-type page by
 * poe2db itself — but individual entries' own `ring`/`belt` spawn tags are
 * *not* reliable for this specific mod family (RePoE and poe2db both carry
 * the same tag value, yet poe2db renders some entries on the opposite
 * page from what their own tag says — a "of the Taskmaster" mod tagged
 * "ring" is shown only on the Belt page, and vice versa for others).
 * Page placement, not the tag, is trusted here. The ordinary pools
 * (normal/corrupted/desecrated/essence) come from loadPoe2dbMods.ts.
 */
const POOLS_TO_TRUST_FROM_POE2DB = ["breach_minion", "breach_caster", "breach_otherworldly"];

/** Per RePoE item_class, the set of trade stat ids poe2db's page placement confirms are reachable via Genesis Tree / Otherworldly. Silently omits any item class whose pages weren't scraped. */
export async function loadPoe2dbGenesisTreeStatIds(
  rawCacheDir: string,
  statIndex: TradeStatIndex,
): Promise<Map<string, Set<string>>> {
  const byItemClass = new Map<string, Set<string>>();

  for (const [itemClass, slugs] of Object.entries(POE2DB_MOD_PAGES)) {
    const statIds = new Set<string>();
    for (const slug of slugs) {
      let file: Poe2dbPageFile;
      try {
        file = JSON.parse(await readFile(path.join(rawCacheDir, "poe2db", `${slug}.json`), "utf8")) as Poe2dbPageFile;
      } catch {
        continue;
      }
      for (const poolName of POOLS_TO_TRUST_FROM_POE2DB) {
        for (const entry of file.pools[poolName] ?? []) {
          const normalized = normalizePoe2dbText(entry.text);
          const resolved = resolveTradeStatId(statIndex, ["explicit", "implicit"], normalized);
          if (resolved) statIds.add(resolved.id);
        }
      }
    }
    if (statIds.size > 0) byItemClass.set(itemClass, statIds);
  }

  return byItemClass;
}
