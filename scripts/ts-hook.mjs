// Agar skrip Node bisa memakai modul TypeScript aplikasi langsung (tanpa build, tanpa dependensi tambahan).
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const src = new URL("../src/", import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    const local = specifier.startsWith("@/") ? new URL(specifier.slice(2), src).href
      : specifier.startsWith(".") && context.parentURL?.endsWith(".ts") ? new URL(specifier, context.parentURL).href
      : null;
    if (local) {
      for (const ext of [".ts", "/index.ts"]) {
        if (fs.existsSync(fileURLToPath(local + ext))) return { url: pathToFileURL(fileURLToPath(local + ext)).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".ts")) return next(url, context);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileURLToPath(url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
