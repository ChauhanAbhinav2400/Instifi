import "dotenv/config";
import pg from "pg";
import {
  applyMigrations,
  assertSafeTestDatabaseUrl,
  checkSchema,
  loadMigrations,
  rollbackMigrations,
  type MigrationLogger,
} from "../apps/api/src/db/migrate.ts";

/**
 * Migration CLI (plan `30-data.md` §6).
 *
 *   tsx scripts/migrate.ts            apply every pending up migration
 *   tsx scripts/migrate.ts --check    fail on drift, checksum mismatch, or floats
 *   tsx scripts/migrate.ts --to 0002  run down migrations until 0002 is the head
 *
 * A single connection is required: the runner holds a session advisory lock for
 * the whole run.
 */

const log: MigrationLogger = (line) => console.log(line);

function usage(): never {
  console.error(
    [
      "usage: tsx scripts/migrate.ts [--check | --to <version>] [--dir <path>]",
      "",
      "  --check        verify applied migrations and forbid float columns",
      "  --to <version> roll back until <version> is the head (e.g. 0002)",
      "  --dir <path>   migrations directory (default apps/api/src/db/migrations)",
    ].join("\n"),
  );
  process.exit(2);
}

interface Options {
  mode: "apply" | "check" | "rollback";
  to: string | null;
  dir: string | undefined;
}

function parseArgs(argv: string[]): Options {
  let mode: Options["mode"] = "apply";
  let to: string | null = null;
  let dir: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") {
      mode = "check";
    } else if (arg === "--to") {
      mode = "rollback";
      to = argv[index + 1] ?? null;
      if (!to || !/^[0-9]{4}$/.test(to)) usage();
      index += 1;
    } else if (arg === "--dir") {
      dir = argv[index + 1] ?? null;
      if (!dir) usage();
      index += 1;
    } else {
      usage();
    }
  }
  return { mode, to, dir };
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  const url = process.env.DATABASE_URL;
  if (!url || url.trim().length === 0) {
    console.error("[migrate] error: DATABASE_URL is not set");
    return 2;
  }
  if (process.env.NODE_ENV === "test") {
    assertSafeTestDatabaseUrl(url);
  }

  if (!options.dir && loadMigrations().length === 0) {
    console.error("[migrate] error: no migrations found");
    return 2;
  }

  const client = new pg.Client({ connectionString: url, application_name: "instifi-migrate" });
  await client.connect();
  try {
    if (options.mode === "check") {
      const report = await checkSchema(client, { dir: options.dir });
      log(`[check] schema matches ${report.migrations} migrations`);
      log(`tables=${report.tables} float_columns=${report.floatColumns}`);
      return report.floatColumns === 0 ? 0 : 1;
    }
    if (options.mode === "rollback") {
      await rollbackMigrations(client, {
        to: options.to ?? "0000",
        dir: options.dir,
        log,
      });
      return 0;
    }
    await applyMigrations(client, { dir: options.dir, log });
    return 0;
  } finally {
    await client.end();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`[migrate] error: ${(error as Error).message}`);
    process.exitCode = 1;
  });