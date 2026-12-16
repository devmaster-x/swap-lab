"use client";

import { createContext, useContext } from "react";
import type { WebSettings } from "../consts/web.ts";

export const SettingsContext = createContext<WebSettings | null>(null);

export function useSettings(): WebSettings {
  const settings = useContext(SettingsContext);
  if (settings === null) throw new Error("the page settings are missing");
  return settings;
}
