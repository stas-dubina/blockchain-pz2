const { mkdirSync, writeFileSync } = require("node:fs");
const { artifacts, ethers } = require("hardhat");
const solc = require("solc");
const { scenario } = require("./scenario.cjs");

const file = "contracts/EquipmentEscrow.sol";

function lessPacked(source) {
  return source
    .replace(
      /address customer;\s+uint64 deliveryDeadline;\s+Status status;\s+address provider;\s+uint64 reviewDeadline;\s+bool reputationRecorded;\s+address arbiter;\s+uint96 amount;/u,
      "address customer; address provider; address arbiter; uint64 deliveryDeadline; uint64 reviewDeadline; uint96 amount; Status status; bool reputationRecorded;",
    )
    .replace(
      "Order(msg.sender, deadline, Status.Funded, provider, 0, false, arbiter, amount, passportId, bytes32(0))",
      "Order(msg.sender, provider, arbiter, deadline, 0, amount, Status.Funded, false, passportId, bytes32(0))",
    );
}

async function main() {
  const [admin, customer, provider, arbiter] = await ethers.getSigners();
  const original = await artifacts.getBuildInfo(`${file}:EquipmentEscrow`);
  if (!original) throw new Error("Build info is missing");
  const optimized = original.input.sources[file].content;
  const cases = {
    final: optimized,
    unpacked: lessPacked(optimized),
    storageAddresses: optimized.replace(/public immutable (token|registry)/gu, "public $1"),
  };
  const results = {};
  for (const [name, source] of Object.entries(cases)) {
    if (name !== "final" && source === optimized) throw new Error(`Baseline ${name} no longer matches source`);
    const input = structuredClone(original.input);
    input.sources[file].content = source;
    const output = JSON.parse(solc.compile(JSON.stringify(input)));
    const errors = output.errors?.filter(({ severity }) => severity === "error");
    if (errors?.length) throw new Error(errors.map(({ formattedMessage }) => formattedMessage).join("\n"));
    const compiled = output.contracts[file].EquipmentEscrow;
    const factory = new ethers.ContractFactory(compiled.abi, compiled.evm.bytecode.object, admin);
    const token = await ethers.deployContract("ServiceToken", [admin.address, ethers.parseEther("100000")], admin);
    const registry = await ethers.deployContract("ServiceRegistry", [admin.address], admin);
    const escrow = await factory.deploy(await token.getAddress(), await registry.getAddress(), admin.address);
    await escrow.waitForDeployment();
    for (const [role, account] of [
      [await registry.CUSTOMER_ROLE(), customer.address],
      [await registry.PROVIDER_ROLE(), provider.address],
      [await registry.ARBITER_ROLE(), arbiter.address],
      [await registry.RECORDER_ROLE(), await escrow.getAddress()],
    ]) await (await registry.grantRole(role, account)).wait();
    await (await token.transfer(customer.address, ethers.parseEther("1000"))).wait();
    results[name] = {
      deployment: Number((await escrow.deploymentTransaction().wait()).gasUsed),
      ...(await scenario({ escrow, token, registry, admin, customer, provider, arbiter })).gas,
    };
  }
  const deltas = {
    packing: { function: "fund", before: results.unpacked.fund, after: results.final.fund },
    immutable: {
      function: "syncReputation",
      before: results.storageAddresses.syncReputation,
      after: results.final.syncReputation,
    },
  };
  mkdirSync("results", { recursive: true });
  writeFileSync("results/gas.json", JSON.stringify({ results, deltas }, null, 2) + "\n");
  console.table(results);
  console.table(deltas);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
