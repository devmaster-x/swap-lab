/**
 * Lets a test load a component written in TSX: Node reads `.ts` files by cutting out their types, but not `.tsx`.
 * A test registers this file, then imports the component. Only the page components that need no browser are loaded
 * this way, to be shown as markup.
 */

import fs from "node:fs";
import type { LoadHook } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

export const load: LoadHook = async (url, context, nextLoad) => {
  if (!url.endsWith(".tsx")) return nextLoad(url, context);
  const file = fileURLToPath(url);
  const { outputText } = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2023,
      jsx: ts.JsxEmit.ReactJSX,
      verbatimModuleSyntax: true,
    },
  });
  return { format: "module", source: outputText, shortCircuit: true };
};
