/**
 * RePoE `item_class` -> the poe2db.tw pages (poe2db.tw/us/{slug}) that carry
 * that class's "Modifiers Calc" data (`new ModsView({...})`). poe2db lists
 * every such page on its own index, https://poe2db.tw/us/Modifiers — that's
 * where these slugs come from, verified against a live pull.
 *
 * Armour classes don't have the data on their own page (poe2db.tw/us/Helmets
 * has none): it's split per attribute requirement instead, one page per
 * combination, since a strength helmet and an intelligence helmet roll
 * different defences. Jewels are split per base, which also keeps Time-Lost
 * (radius) jewels apart from ordinary ones.
 *
 * Deliberately absent, so they stay on RePoE (see parse.ts):
 * - TowerShield, CrestShield, Targe: poe2db has no modifier data for shields
 *   at all (absent from the index; Tower_Shields and Crest_Shields carry no
 *   ModsView, Tower_Shields_str etc. are 404).
 * - Map (Waystones_low_tier/mid_tier/top_tier): every waystone mod is a
 *   multi-line bundle ("... / 15% more Waystones found in Area") that matches
 *   no trade stat — 0 of 46 did against a live pull.
 * - TowerAugmentation (Breach_Tablet, Ritual_Tablet, ...): many tablet mods
 *   render as raw internal stat names ("map pack size +% [5,7]") and the rest
 *   say "Area contains" where trade says "Map contains" — 9 of 30 matched.
 * - Claw, Flail: pages exist, but those weapons aren't in the game yet (see
 *   categoryItemClasses.ts).
 */
const ATTRIBUTES = ["str", "dex", "int", "str_dex", "str_int", "dex_int"];

export const POE2DB_MOD_PAGES: Record<string, string[]> = {
  Dagger: ["Daggers"],
  "One Hand Sword": ["One_Hand_Swords"],
  "One Hand Axe": ["One_Hand_Axes"],
  "One Hand Mace": ["One_Hand_Maces"],
  Spear: ["Spears"],
  "Two Hand Sword": ["Two_Hand_Swords"],
  "Two Hand Axe": ["Two_Hand_Axes"],
  "Two Hand Mace": ["Two_Hand_Maces"],
  Warstaff: ["Quarterstaves"],
  Talisman: ["Talismans"],
  TrapTool: ["Traps"],
  Bow: ["Bows"],
  Crossbow: ["Crossbows"],
  Wand: ["Wands"],
  Sceptre: ["Sceptres"],
  Staff: ["Staves"],
  Helmet: ATTRIBUTES.map((a) => `Helmets_${a}`),
  "Body Armour": [...ATTRIBUTES, "str_dex_int"].map((a) => `Body_Armours_${a}`),
  Gloves: ATTRIBUTES.map((a) => `Gloves_${a}`),
  Boots: ATTRIBUTES.map((a) => `Boots_${a}`),
  Quiver: ["Quivers"],
  Focus: ["Foci"],
  Buckler: ["Bucklers"],
  Amulet: ["Amulets"],
  Belt: ["Belts"],
  Ring: ["Rings"],
  Jewel: [
    "Ruby",
    "Emerald",
    "Sapphire",
    "Diamond",
    "Time-Lost_Ruby",
    "Time-Lost_Emerald",
    "Time-Lost_Sapphire",
    "Time-Lost_Diamond",
  ],
  LifeFlask: ["Life_Flasks"],
  ManaFlask: ["Mana_Flasks"],
  UtilityFlask: ["Charms"],
};

/** The page a single base item's own mods live on, when its class is split per base (jewels): "Time-Lost Sapphire" -> "Time-Lost_Sapphire". */
export function poe2dbPageForBase(itemClass: string, baseName: string): string | undefined {
  const slug = baseName.replace(/ /g, "_");
  return POE2DB_MOD_PAGES[itemClass]?.includes(slug) ? slug : undefined;
}
