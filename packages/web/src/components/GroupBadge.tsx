/** `variant` picks the colour when it isn't the text itself (an alloy badge reads "Swift Alloy"). */
export function GroupBadge({ group, variant, title }: { group: string; variant?: string; title?: string }) {
  return (
    <span className={`group-badge group-${(variant ?? group).toLowerCase()}`} title={title}>
      {group}
    </span>
  );
}

export function alloyBadgeTitle(alloy: string): string {
  return `On this item type, only ${alloy} (a Verisium Alloy) adds this modifier`;
}

/** A Verisium Alloy that is the only way to get a modifier on the item types still possible. */
export function AlloyBadge({ alloy }: { alloy: string }) {
  return <GroupBadge group={alloy} variant="alloy" title={alloyBadgeTitle(alloy)} />;
}
