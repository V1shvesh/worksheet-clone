// `pnpm db:seed` — demo accounts and a shared demo workbook for manual testing.
// `pnpm db:seed --clean-test-accounts` also deletes the throwaway accounts that
// automated runs leave behind (emails at THROWAWAY_EMAIL_DOMAIN), and every
// workbook that only they belonged to.
//
// Local only: refuses production and any database not on this machine.
import argon2 from "argon2";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import {
  createEmptyWorkbook,
  encodeFormula,
  getSheetName,
  readColOrder,
  readRowOrder,
  readSheetOrder,
  setCell,
  setSheetName,
  type CellData,
} from "@worksheet-clone/shared";
import { config } from "../config.js";
import { storeDocumentState } from "../domain/documents.js";
import { addMember } from "../domain/members.js";
import { createWorkbook } from "../domain/workbooks.js";
import { db, pool } from "./client.js";
import {
  DEMO_ACCOUNTS,
  DEMO_PASSWORD,
  DEMO_WORKBOOK_NAME,
  THROWAWAY_EMAIL_DOMAIN,
} from "./seed-accounts.js";
import { users, workbookMembers, workbooks } from "./schema.js";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function assertLocalDatabase(): void {
  if (config.nodeEnv === "production") {
    throw new Error("db:seed refuses to run with NODE_ENV=production");
  }
  const host = new URL(config.databaseUrl).hostname;
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(`db:seed only runs against a local database (DATABASE_URL host is ${host})`);
  }
}

async function cleanThrowawayAccounts(): Promise<{ users: number; workbooks: number }> {
  const pattern = `%${THROWAWAY_EMAIL_DOMAIN}`;
  // Workbooks with no member outside the throwaway accounts go first (their
  // documents and snapshots cascade); shared ones keep their other members.
  const deletedWorkbooks = await db.execute(sql`
    delete from ${workbooks} w
    where not exists (
      select 1 from ${workbookMembers} m join ${users} u on u.id = m.user_id
      where m.workbook_id = w.id and u.email not like ${pattern}
    )`);
  const deletedUsers = await db.execute(sql`delete from ${users} where email like ${pattern}`);
  return { users: deletedUsers.rowCount ?? 0, workbooks: deletedWorkbooks.rowCount ?? 0 };
}

/** Creates the account, or resets its password so the documented one always works. */
async function upsertUser(email: string, passwordHash: string): Promise<string> {
  const [row] = await db
    .insert(users)
    .values({ email, passwordHash })
    .onConflictDoUpdate({ target: users.email, set: { passwordHash } })
    .returning({ id: users.id });
  if (!row) throw new Error(`could not upsert ${email}`);
  return row.id;
}

/** A small budget with two SUM totals, built the way the server seeds new documents. */
function demoDocument(): Uint8Array {
  const doc = new Y.Doc();
  createEmptyWorkbook(doc);
  const [sheetId] = readSheetOrder(doc);
  if (!sheetId) throw new Error("empty workbook has no sheet");
  doc.transact(() => setSheetName(doc, sheetId, "Budget"));
  const rows = readRowOrder(doc, sheetId);
  const cols = readColOrder(doc, sheetId);
  const ctx = {
    sheetId,
    sheetIdByName: (name: string) =>
      name.toLowerCase() === getSheetName(doc, sheetId)?.toLowerCase() ? sheetId : undefined,
    resolver: () => ({ rowId: (i: number) => rows[i]!, colId: (i: number) => cols[i]! }),
  };
  const put = (row: number, col: number, data: CellData) =>
    setCell(doc, sheetId, rows[row]!, cols[col]!, data);
  const table: [string, number, number][] = [
    ["Rent", 1200, 1200],
    ["Groceries", 450, 480],
    ["Transport", 120, 95],
    ["Utilities", 160, 175],
  ];
  doc.transact(() => {
    put(0, 0, { v: "Category" });
    put(0, 1, { v: "January" });
    put(0, 2, { v: "February" });
    table.forEach(([label, jan, feb], i) => {
      put(i + 1, 0, { v: label });
      put(i + 1, 1, { v: jan });
      put(i + 1, 2, { v: feb });
    });
    put(5, 0, { v: "Total" });
    put(5, 1, { f: encodeFormula("=SUM(B2:B5)", ctx) });
    put(5, 2, { f: encodeFormula("=SUM(C2:C5)", ctx) });
  });
  return Y.encodeStateAsUpdate(doc);
}

async function seedDemoWorkbook(ownerId: string): Promise<"created" | "exists"> {
  const [existing] = await db
    .select({ id: workbooks.id })
    .from(workbooks)
    .innerJoin(workbookMembers, eq(workbookMembers.workbookId, workbooks.id))
    .where(
      and(
        eq(workbooks.name, DEMO_WORKBOOK_NAME),
        eq(workbookMembers.userId, ownerId),
        eq(workbookMembers.role, "owner"),
      ),
    )
    .limit(1);
  if (existing) return "exists";

  const workbook = await createWorkbook(ownerId, DEMO_WORKBOOK_NAME);
  await addMember(ownerId, workbook.id, DEMO_ACCOUNTS.editor, "editor");
  await addMember(ownerId, workbook.id, DEMO_ACCOUNTS.viewer, "viewer");
  // Nobody has a brand-new workbook open, so storing its first state here is
  // exactly what the server would do on first load (seed once, store at once).
  await storeDocumentState(workbook.id, demoDocument());
  return "created";
}

async function main(): Promise<void> {
  assertLocalDatabase();
  if (process.argv.includes("--clean-test-accounts")) {
    const removed = await cleanThrowawayAccounts();
    console.log(
      `removed ${removed.users} throwaway accounts (*${THROWAWAY_EMAIL_DOMAIN}) and ${removed.workbooks} workbooks only they belonged to`,
    );
  }

  const passwordHash = await argon2.hash(DEMO_PASSWORD, { type: argon2.argon2id });
  const ownerId = await upsertUser(DEMO_ACCOUNTS.owner, passwordHash);
  await upsertUser(DEMO_ACCOUNTS.editor, passwordHash);
  await upsertUser(DEMO_ACCOUNTS.viewer, passwordHash);
  const workbook = await seedDemoWorkbook(ownerId);

  console.log(
    `demo accounts ready: ${Object.values(DEMO_ACCOUNTS).join(", ")} (password in apps/server/src/db/seed-accounts.ts)`,
  );
  console.log(`"${DEMO_WORKBOOK_NAME}" ${workbook === "created" ? "created" : "already exists"}`);
}

try {
  await main();
} catch (error) {
  console.error("db:seed failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
