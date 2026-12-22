import { config } from "dotenv";
import { resolve } from "path";
import { createClient } from "@libsql/client";

config({ path: resolve(process.cwd(), ".env.local") });
config({ path: resolve(process.cwd(), ".env") });

const apply = process.argv.includes("--apply");
const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;

if (!url || !authToken) {
  throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required");
}

const additions = [
  ["Campaign", "requestedLeadCount", 'ALTER TABLE "Campaign" ADD COLUMN "requestedLeadCount" INTEGER NOT NULL DEFAULT 5'],
  ["Campaign", "emailsSent", 'ALTER TABLE "Campaign" ADD COLUMN "emailsSent" INTEGER NOT NULL DEFAULT 0'],
  ["Campaign", "companySize", 'ALTER TABLE "Campaign" ADD COLUMN "companySize" TEXT'],
  ["Campaign", "targetRole", 'ALTER TABLE "Campaign" ADD COLUMN "targetRole" TEXT'],
  ["Campaign", "techStack", 'ALTER TABLE "Campaign" ADD COLUMN "techStack" TEXT'],
  ["Research", "reviewStatus", 'ALTER TABLE "Research" ADD COLUMN "reviewStatus" TEXT NOT NULL DEFAULT \'pending\''],
  ["Outreach", "reviewStatus", 'ALTER TABLE "Outreach" ADD COLUMN "reviewStatus" TEXT NOT NULL DEFAULT \'pending\''],
  ["Outreach", "needsHumanReview", 'ALTER TABLE "Outreach" ADD COLUMN "needsHumanReview" INTEGER NOT NULL DEFAULT 0'],
  ["Outreach", "regenerateCount", 'ALTER TABLE "Outreach" ADD COLUMN "regenerateCount" INTEGER NOT NULL DEFAULT 0'],
];

const client = createClient({ url, authToken });

try {
  const existingByTable = new Map();
  for (const table of new Set(additions.map(([name]) => name))) {
    const result = await client.execute(`PRAGMA table_info("${table}")`);
    existingByTable.set(table, new Set(result.rows.map((row) => String(row.name))));
  }

  const missing = additions.filter(
    ([table, column]) => !existingByTable.get(table)?.has(column)
  );

  if (missing.length === 0) {
    console.log("Turso schema is already up to date.");
  } else if (!apply) {
    console.log("Missing Turso columns:");
    missing.forEach(([table, column]) => console.log(`- ${table}.${column}`));
    console.log("Run again with --apply to add them without deleting existing data.");
  } else {
    for (const [table, column, sql] of missing) {
      await client.execute(sql);
      console.log(`Added ${table}.${column}`);
    }
    console.log("Turso schema migration completed.");
  }
} finally {
  client.close();
}
