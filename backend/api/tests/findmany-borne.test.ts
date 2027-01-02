import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { UNBOUNDED_QUERIES } from "../src/shared/unboundedQueries.js";

const root = fileURLToPath(new URL("../src", import.meta.url));

it("chaque findMany est borné ou justifié", () => {
  const found: Record<string, number> = {};
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const file = join(entry.parentPath, entry.name);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\.findMany\(/g)) {
      const start = m.index + m[0].length;
      let i = start;
      for (let depth = 1; depth && i < src.length; i++) depth += src[i] === "(" ? 1 : src[i] === ")" ? -1 : 0;
      // Seul le premier niveau compte : un `take` imbriqué ne borne pas la requête.
      let depth = 0;
      let body = "";
      for (const ch of src.slice(start, i - 1)) {
        if ("{[(".includes(ch)) depth++;
        else if ("}])".includes(ch)) depth--;
        else if (depth <= 1) body += ch;
      }
      if (/\btake\b|\.\.\.page\b|\.\.\.\(maskedIds/.test(body)) continue;
      const key = relative(root, file).split(sep).join("/");
      found[key] = (found[key] ?? 0) + 1;
    }
  }
  expect(found).toEqual(Object.fromEntries(Object.entries(UNBOUNDED_QUERIES).map(([k, v]) => [k, v.count])));
});
