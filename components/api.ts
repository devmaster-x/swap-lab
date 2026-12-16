"use client";

/** Reads the data service, and listens for its changes. */

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { askAgainAfterWait, askService, retryOnce } from "./ask-service.ts";
import { useSettings } from "./settings.tsx";

/** How often the data is asked for again when no change is announced. */
export const REFRESH_MS = 10_000;
/** The wait before listening again after the service refused the connection. */
const LISTEN_AGAIN_MS = 30_000;

/** `keep` shows the last answer while a new question is on its way. */
export function useApi<T>(path: string, options: { keep?: boolean } = {}) {
  const { apiUrl } = useSettings();
  return useQuery<T, Error>({
    queryKey: ["api", apiUrl, path],
    queryFn: ({ signal }) => askService<T>(`${apiUrl}${path}`, signal),
    refetchInterval: REFRESH_MS,
    retry: retryOnce,
    placeholderData: options.keep ? keepPreviousData : undefined,
  });
}

/** Asks again what the service refused for asking too often, when the wait it asked for is over. */
export function useAskAgainAfterWait(): void {
  const queryClient = useQueryClient();
  useEffect(() => askAgainAfterWait(askService.pause, queryClient), [queryClient]);
}

/** Asks for everything again as soon as the service says the data changed. */
export function useLiveUpdates(): void {
  const { apiUrl } = useSettings();
  const queryClient = useQueryClient();
  useEffect(() => {
    let source: EventSource;
    let again: ReturnType<typeof setTimeout> | undefined;
    const listen = (): void => {
      source = new EventSource(`${apiUrl}/api/live`);
      source.addEventListener("change", () => void queryClient.invalidateQueries());
      // A dropped connection is reopened by the browser; a refused one is not.
      source.addEventListener("error", () => {
        if (source.readyState === EventSource.CLOSED) again = setTimeout(listen, LISTEN_AGAIN_MS);
      });
    };
    listen();
    return () => {
      clearTimeout(again);
      source.close();
    };
  }, [apiUrl, queryClient]);
}
