import { BotTag } from "./bot-tag.tsx";

/**
 * What names a trader in a table: the demo bot, or the visitor's own wallet. Nothing for anyone else, whose address
 * the table shows instead. `narrow`: the copy shown only where the table has dropped its trader column.
 */
export function TraderTag({ bot, own, narrow = false }: { bot: boolean; own: boolean; narrow?: boolean }) {
  if (bot) return <BotTag narrow={narrow} />;
  return own ? <span className={narrow ? "tag only-narrow" : "tag"}>You</span> : null;
}
