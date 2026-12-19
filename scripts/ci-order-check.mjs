// Extra checks require the current Actions Node 22 release and disposable PostgreSQL service.
import { execFileSync } from "node:child_process";

if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_WORKFLOW === "SyncStock CI") {
  execFileSync("npm", ["run", "test:launch-safety"], { stdio: "inherit" });
  await import("./order-postgres-smoke.mjs");
}
