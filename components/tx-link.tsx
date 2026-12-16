"use client";

import { shortHex } from "../utils/format.ts";
import { useSettings } from "./settings.tsx";

/** A transaction, linked to the network's explorer where the network has one. */
export function TxLink({ hash }: { hash: string }) {
  const { explorerUrl } = useSettings().network;
  if (explorerUrl === null) return <span title={hash}>{shortHex(hash)}</span>;
  return (
    <a href={`${explorerUrl}/tx/${hash}`} target="_blank" rel="noreferrer" title={hash}>
      {shortHex(hash)}
    </a>
  );
}
