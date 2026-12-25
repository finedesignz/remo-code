import postgres from "postgres";
import { config } from "../config.ts";

export const sql = postgres(config.databaseUrl, {
  max: 10,
  idle_timeout: 20,
  connect_timeout: 10,
  // Bug report (2026-12-25, project 'Hub self-capture'): a failed connect
  // attempt (e.g. CONNECT_TIMEOUT to the PG host) surfaced as an
  // unhandledRejection that kept re-firing until the self-capture dedupe
  // window expired. postgres.js's internal connection retry/keepalive
  // machinery emits connection-level errors on the client itself; without an
  // `onclose`/error listener those become unhandled promise rejections rather
  // than being recoverable, because nothing in this module ever listens for
  // them. Registering a no-op `onclose` here gives postgres.js's internal
  // error path a handler so a connect timeout is swallowed by the pool's own
  // reconnect logic instead of becoming a process-level unhandledRejection;
  // actual failures still surface at the call site because every query awaits
  // `sql\`...\`` directly and gets its own rejected promise there.
  onclose: () => {
    console.warn('[db] postgres connection closed (pool will reconnect on next query)');
  },
});
