import { z } from "zod";
import { credentialKindSchema, packStoredValue } from "../../../../kinds.js";

const rowSchema = z.object({
  name: z.string().trim().min(1),
  kind: credentialKindSchema.default("secret"),
  value: z.string().nullish(),
  access: z.unknown().optional(),
  service: z.string().nullish(),
  description: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
});

function envRows(content: string) {
  const rows = [];
  let description: string | undefined;
  for (const raw of content.split("\n")) {
    const line = raw.trim();
    if (!line) { description = undefined; continue; }
    if (line.startsWith("#")) {
      description = line.replace(/^#+\s*/, "").trim();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error("Missing assignment");
    let value = line.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = JSON.parse(value);
    else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    rows.push({ name: line.slice(0, eq), value, description });
    description = undefined;
  }
  return rows;
}

// Preview and commit use the same validation. Never return parser errors or file content.
export function parseImport(content: string, format: "env" | "json") {
  try {
    const source = format === "json" ? JSON.parse(content.trim()) : envRows(content);
    const rows = z.array(rowSchema).min(1).parse(source);
    const names = new Set<string>();
    for (const row of rows) {
      if (names.has(row.name)) throw new Error("Duplicate name");
      names.add(row.name);
      packStoredValue(row.kind, row.value ?? undefined, row.access);
    }
    return rows;
  } catch {
    throw new Error("Invalid catalog import.");
  }
}
