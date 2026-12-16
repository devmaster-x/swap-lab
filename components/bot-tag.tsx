/** Marks what the demo trader did. `narrow`: the copy shown only where a table has dropped its column. */
export function BotTag({ narrow = false }: { narrow?: boolean }) {
  return <span className={narrow ? "tag only-narrow" : "tag"}>Demo bot</span>;
}
