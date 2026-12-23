const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { join } = require("node:path");

const home = process.env.USERPROFILE || process.env.HOME || "";
const venv = join(home, "slither-venv", process.platform === "win32" ? "Scripts/slither.exe" : "bin/slither");
const command = existsSync(venv) ? venv : "slither";
const result = spawnSync(command, [".", "--hardhat-ignore-compile", "--filter-paths", "node_modules", "--fail-none"], {
  stdio: "inherit",
});
if (result.error) {
  console.error(`Slither not found: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
