import "../loadEnv.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { parseConfig } from "../config.js";
const currentDir = dirname(fileURLToPath(import.meta.url));
let migrationsDirectory = join(currentDir, "migrations");
if (!existsSync(migrationsDirectory)) {
    const fallbackSrc = resolve(currentDir, "../../src/db/migrations");
    const fallbackCwd = resolve(process.cwd(), "apps/api/src/db/migrations");
    if (existsSync(fallbackSrc)) {
        migrationsDirectory = fallbackSrc;
    }
    else if (existsSync(fallbackCwd)) {
        migrationsDirectory = fallbackCwd;
    }
}
const migrationNamePattern = /^\d{4}_[a-z0-9_]+\.sql$/;
// This alternate 0003 branch was superseded by 0003_phone_auth_and_otp.sql.
const retiredMigrations = new Set(["0003_phone_auth.sql"]);
const advisoryLockKey = 7_318_402_115;
export async function applyDatabaseMigrations(database) {
    const files = (await readdir(migrationsDirectory))
        .filter((name) => migrationNamePattern.test(name) && !retiredMigrations.has(name))
        .sort();
    const migrations = await Promise.all(files.map(async (name) => {
        const sql = await readFile(join(migrationsDirectory, name), "utf8");
        return {
            name,
            sql,
            checksum: createHash("sha256").update(sql).digest("hex"),
        };
    }));
    const client = await database.connect();
    let lockAcquired = false;
    try {
        const tableResult = await client.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS table_exists");
        const migrationTableExists = Boolean(tableResult.rows[0]?.table_exists);
        let appliedMigrations = new Map();
        if (migrationTableExists) {
            const result = await client.query("SELECT name, checksum FROM schema_migrations");
            appliedMigrations = new Map(result.rows.map((row) => [row.name, row.checksum]));
        }
        const migrationsAreCurrent = migrationTableExists && migrations.every(({ name }) => appliedMigrations.has(name));
        if (migrationsAreCurrent) {
            for (const { name, checksum } of migrations) {
                if (appliedMigrations.get(name) !== checksum) {
                    console.warn(`Applied migration ${name} has a different checksum; leaving it untouched.`);
                }
            }
            console.info("Database migrations are up to date; skipping migration lock.");
        }
        else {
            console.info("Waiting for database migration lock.");
            await client.query("SELECT pg_advisory_lock($1)", [advisoryLockKey]);
            lockAcquired = true;
            console.info("Database migration lock acquired.");
            await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          name text PRIMARY KEY,
          checksum text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);
            const result = await client.query("SELECT name, checksum FROM schema_migrations");
            appliedMigrations = new Map(result.rows.map((row) => [row.name, row.checksum]));
            for (const { name, sql, checksum } of migrations) {
                const existingChecksum = appliedMigrations.get(name);
                if (existingChecksum !== undefined) {
                    if (existingChecksum !== checksum) {
                        console.warn(`Applied migration ${name} has a different checksum; leaving it untouched.`);
                    }
                    continue;
                }
                console.info(`Applying database migration ${name}.`);
                await client.query("BEGIN");
                try {
                    await client.query(sql);
                    await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [name, checksum]);
                    await client.query("COMMIT");
                    appliedMigrations.set(name, checksum);
                    console.info(`Applied ${name}`);
                }
                catch (error) {
                    await client.query("ROLLBACK");
                    throw error;
                }
            }
        }
        console.info("Database migrations are up to date.");
        try {
            await client.query(`
        INSERT INTO app_users (display_name, username, email, avatar, bio, status_text)
        VALUES
          ('Alex Rivera', 'alex', 'alex@connectsphere.app', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=150&q=80', 'Product designer & creative coder', 'Building cool apps'),
          ('Aman Gupta', 'aman', 'aman@connectsphere.app', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=150&q=80', 'Full-stack developer', 'Available for collaboration'),
          ('Riya Sen', 'riya', 'riya@connectsphere.app', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=150&q=80', 'Community lead & UI enthusiast', 'Let us connect!'),
          ('Vikas Patel', 'vikas', 'vikas@connectsphere.app', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=150&q=80', 'Backend & Cloud Engineer', 'Focus mode 🎧'),
          ('Sneha Verma', 'sneha', 'sneha@connectsphere.app', 'https://images.unsplash.com/photo-1517841905240-472988babdf9?auto=format&fit=crop&w=150&q=80', 'Tech researcher & writer', 'Reading docs'),
          ('Kunal Sharma', 'kunal', 'kunal@connectsphere.app', 'https://images.unsplash.com/photo-1539571696357-5a69c17a67c6?auto=format&fit=crop&w=150&q=80', 'Frontend Engineer', 'Available to chat')
        ON CONFLICT (username) DO NOTHING
      `);
        }
        catch { }
    }
    finally {
        try {
            if (lockAcquired) {
                await client.query("SELECT pg_advisory_unlock($1)", [advisoryLockKey]);
            }
        }
        finally {
            client.release();
        }
    }
}
async function migrateFromCommandLine() {
    const config = parseConfig(process.env);
    if (!config.databaseUrl) {
        throw new Error("DATABASE_URL is required to run database migrations.");
    }
    const pool = new Pool({
        connectionString: config.databaseUrl,
        max: 1,
        connectionTimeoutMillis: 5_000,
        ...(config.databaseSsl ? { ssl: { rejectUnauthorized: true } } : {}),
    });
    try {
        await applyDatabaseMigrations(pool);
    }
    finally {
        await pool.end();
    }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await migrateFromCommandLine();
}
