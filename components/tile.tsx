import type { ReactNode } from "react";

/** One headline figure. */
export function Tile({ label, note, children }: { label: string; note: string; children: ReactNode }) {
  return (
    <div className="card tile">
      <span>{label}</span>
      <strong>{children}</strong>
      <small>{note}</small>
    </div>
  );
}
