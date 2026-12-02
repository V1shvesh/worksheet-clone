// Demo accounts for LOCAL development and manual testing only (`pnpm db:seed`).
// The seed script refuses to run against production or a non-local database,
// so these credentials never exist anywhere but a developer's own machine.

/** Shared by all three demo accounts; log in at http://localhost:5173 with any of them. */
export const DEMO_PASSWORD = "demo-password-1234";

export const DEMO_ACCOUNTS = {
  owner: "alice@demo.test",
  editor: "bob@demo.test",
  viewer: "carol@demo.test",
} as const;

/** Owned by alice, shared with bob (editor) and carol (viewer). */
export const DEMO_WORKBOOK_NAME = "Demo budget";

/**
 * Accounts created by automated test runs and browser checks all use this
 * domain (unique timestamped addresses). `--clean-test-accounts` deletes them.
 */
export const THROWAWAY_EMAIL_DOMAIN = "@example.com";
