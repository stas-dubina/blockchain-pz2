const { mkdirSync, writeFileSync } = require("node:fs");
const { ethers } = require("hardhat");
const { deploy } = require("./deployments.cjs");
const { scenario } = require("./scenario.cjs");

async function main() {
  const [admin, customer, provider, arbiter] = await ethers.getSigners();
  const contracts = await deploy(admin, { customer: customer.address, provider: provider.address, arbiter: arbiter.address });
  const evidence = await scenario({ ...contracts, admin, customer, provider, arbiter });
  const addresses = Object.fromEntries(await Promise.all(Object.entries(contracts).map(async ([name, contract]) =>
    [name, await contract.getAddress()])));
  const result = { chainId: Number((await ethers.provider.getNetwork()).chainId), addresses, ...evidence };
  mkdirSync("results", { recursive: true });
  writeFileSync("results/demo.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
