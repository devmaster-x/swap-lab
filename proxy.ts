/** Runs before every page: gives each page view its content security policy, with a one-time word for its scripts. */

import { NextResponse, type NextRequest } from "next/server";
import { loadWebSettings } from "./consts/web.ts";
import { pageView, POLICY_HEADER } from "./modules/web/policy.ts";
import { createSourcesLoader } from "./modules/web/sources.ts";
import { createLogger } from "./utils/logger.ts";

const sources = createSourcesLoader(() => loadWebSettings(process.env, process.cwd()), createLogger("web"));

export function proxy(request: NextRequest): NextResponse {
  const view = pageView(request.headers, sources(), process.env.NODE_ENV === "development");
  const response = NextResponse.next({ request: { headers: view.requestHeaders } });
  response.headers.set(POLICY_HEADER, view.policy);
  return response;
}

export const config = {
  // Files that never change carry no scripts of their own to allow.
  matcher: [{ source: "/((?!_next/static|icon.svg).*)" }],
};
