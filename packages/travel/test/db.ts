import { PA_MIGRATION_SQL, PA_PHONE_MIGRATION_SQL, PA_TODO_TREE_MIGRATION_SQL, PgPaStore } from "@cc/pa";
import pg from "pg";
import { PgTravelStore, TRAVEL_MIGRATION_SQL, TRAVEL_PLACES_MIGRATION_SQL, TRAVEL_ROUTES_MIGRATION_SQL, TRAVEL_DOCUMENTS_MIGRATION_SQL, TRAVEL_FOLDERS_MIGRATION_SQL, TRAVEL_FOLDER_LINKS_MIGRATION_SQL, TRAVEL_CHAT_MIGRATION_SQL, TRAVEL_REVIEWS_MIGRATION_SQL, TRAVEL_PACKING_NOTES_MIGRATION_SQL, TRAVEL_PACKING_PEOPLE_MIGRATION_SQL, TRAVEL_PACKING_REMOVED_MIGRATION_SQL, TravelOps } from "../src";

export const DB_URL = process.env.TEST_DATABASE_URL;

/** The PA and travel tables in their own schema, so these tests never touch other packages' tables. */
const SCHEMA = "travel_pkg_test";

export async function freshOps(now = new Date("2027-03-01T09:00:00Z")) {
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(`drop schema if exists ${SCHEMA} cascade; create schema ${SCHEMA}`);
  await admin.end();
  const pool = new pg.Pool({ connectionString: DB_URL, options: `-c search_path=${SCHEMA}`, max: 4 });
  await pool.query(PA_MIGRATION_SQL);
  await pool.query(PA_PHONE_MIGRATION_SQL);
  await pool.query(PA_TODO_TREE_MIGRATION_SQL);
  await pool.query(TRAVEL_MIGRATION_SQL);
  await pool.query(TRAVEL_PLACES_MIGRATION_SQL);
  await pool.query(TRAVEL_ROUTES_MIGRATION_SQL);
  await pool.query(TRAVEL_DOCUMENTS_MIGRATION_SQL);
  await pool.query(TRAVEL_FOLDERS_MIGRATION_SQL);
  await pool.query(TRAVEL_FOLDER_LINKS_MIGRATION_SQL);
  await pool.query(TRAVEL_CHAT_MIGRATION_SQL);
  await pool.query(TRAVEL_REVIEWS_MIGRATION_SQL);
  await pool.query(TRAVEL_PACKING_NOTES_MIGRATION_SQL);
  await pool.query(TRAVEL_PACKING_PEOPLE_MIGRATION_SQL);
  await pool.query(TRAVEL_PACKING_REMOVED_MIGRATION_SQL);
  const store = new PgTravelStore(pool);
  const pa = new PgPaStore(pool);
  return { pool, store, pa, ops: new TravelOps(store, pa, { timeZone: "Europe/London", now: () => now }) };
}
