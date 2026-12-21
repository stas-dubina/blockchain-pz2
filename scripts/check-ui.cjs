const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdirSync, readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { setTimeout } = require("node:timers/promises");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const rpcUrl = "http://127.0.0.1:8545";
const appUrl = "http://127.0.0.1:5173";
const children = [];

function start(file, args, monitored = false) {
  const child = spawn(process.execPath, [require.resolve(file), ...args], {
    stdio: monitored ? "inherit" : "ignore",
  });
  children.push(child);
  return child;
}

async function waitReady(check) {
  for (let attempt = 0; attempt < 80; ++attempt) {
    try { if (await check()) return; } catch { /* service is starting */ }
    await setTimeout(250);
  }
  throw new Error("Local service did not start");
}

async function rpc(request) {
  const response = await fetch(rpcUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...request }),
  });
  return response.json();
}

async function screenshot(page, name) {
  await page.screenshot({ path: `results/${name}.png`, fullPage: true });
}

async function readStatus(page, expected) {
  await page.waitForFunction((text) => document.querySelector("#transaction").textContent.includes(text), expected);
}

async function createWalletPage(browser, account) {
  const page = await browser.newPage({ viewport: { width: 1190, height: 800 } });
  await page.exposeFunction("localRpc", async ({ method, params }) => {
    if (method === "eth_accounts" || method === "eth_requestAccounts") return { result: [account] };
    if (method === "eth_sendTransaction") assert.equal(params[0].from.toLowerCase(), account.toLowerCase());
    return rpc({ method, params });
  });
  // Simulate the wallet interface against Hardhat's disposable, unlocked local accounts.
  await page.addInitScript(() => {
    Object.defineProperty(window, "ethereum", {
      value: {
        on() {},
        async request(request) {
          const { error, result } = await window.localRpc(request);
          if (error) throw Object.assign(new Error(error.message), error);
          return result;
        },
      },
    });
  });
  await page.goto(appUrl);
  await page.getByRole("button", { name: "Підключити MetaMask" }).click();
  await page.waitForFunction((address) => document.querySelector("#connection").textContent.includes(address), account);
  return page;
}

async function main() {
  mkdirSync("results", { recursive: true });
  // Abort if a service is already using a port. The check runs on a fresh ledger.
  for (const port of [8545, 5173]) {
    let responsive = false;
    try { await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(500) }); responsive = true; } catch {}
    assert.ok(!responsive, `Port ${port} already in use`);
  }
  const hardhat = "hardhat/internal/cli/cli.js";
  start(hardhat, ["node", "--hostname", "127.0.0.1"]);
  await waitReady(async () => (await rpc({ method: "eth_chainId", params: [] })).result === "0x7a69");
  const deployment = start(hardhat, ["run", "scripts/deploy.cjs", "--network", "localhost"], true);
  const deployCode = await new Promise((resolve) => deployment.once("exit", resolve));
  assert.equal(deployCode, 0);
  const accounts = JSON.parse(readFileSync("public/deployments/31337.json", "utf8"));

  start(join(dirname(require.resolve("vite/package.json")), "bin", "vite.js"), ["--host", "127.0.0.1", "--strictPort"], true);
  await waitReady(async () => (await fetch(appUrl)).ok);
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  try {
    const customer = await createWalletPage(browser, accounts.customer);
    await customer.getByRole("button", { name: "Погодити токени й створити угоду" }).click();
    await readStatus(customer, "Створення угоди · підтверджено");
    await customer.getByRole("button", { name: /№1 · Депозит внесено/u }).waitFor();
    await screenshot(customer, "ui-1-funded");

    const provider = await createWalletPage(browser, accounts.provider);
    await provider.getByRole("button", { name: /№1 · Депозит внесено/u }).click();
    await provider.getByLabel("Короткий опис виконаного ремонту").fill("Заміна підшипника насоса PUMP-17");
    await provider.getByRole("button", { name: "Подати звіт" }).click();
    await readStatus(provider, "Подати звіт · підтверджено");
    await provider.getByRole("heading", { name: /Угода №1 · Роботу подано/u }).waitFor();
    await screenshot(provider, "ui-2-delivered");

    await customer.getByRole("button", { name: /№1 · Роботу подано/u }).click();
    await customer.getByRole("button", { name: "Підтвердити ремонт" }).click();
    await readStatus(customer, "Підтвердити ремонт · підтверджено");
    await customer.getByRole("heading", { name: /Угода №1 · Оплату зараховано/u }).waitFor();
    await screenshot(customer, "ui-3-approved");

    await provider.getByRole("button", { name: "Вивести SVC" }).click();
    await readStatus(provider, "Виведення SVC · підтверджено");
    await provider.waitForFunction(() => document.querySelector("#balance").textContent === "25.0 SVC");
    await provider.getByRole("button", { name: "Записати завершений ремонт" }).click();
    await readStatus(provider, "Записати завершений ремонт · підтверджено");
    await provider.waitForFunction(() => document.querySelector("#reputation").textContent === "1");
    await screenshot(provider, "ui-4-withdrawn");
    console.log("Browser workflow passed for customer and provider against local Ethereum RPC.");
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  for (const child of children) {
    if (child.exitCode === null) child.kill();
  }
});
