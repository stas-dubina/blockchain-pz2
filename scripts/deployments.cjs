const { ethers, network } = require("hardhat");

const verbose = network.name === "sepolia";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function mined(label, tx) {
  if (verbose) console.log(`${label}: ${tx.hash}`);
  for (let attempt = 1; attempt <= 150; attempt++) {
    const receipt = await ethers.provider.getTransactionReceipt(tx.hash).catch(() => null);
    if (receipt) {
      if (receipt.status !== 1) throw new Error(`${label} failed in block ${receipt.blockNumber}`);
      if (verbose) console.log(`  mined in block ${receipt.blockNumber}`);
      return receipt;
    }
    if (verbose && attempt % 15 === 0) console.log("  still waiting...");
    await sleep(4000);
  }
  throw new Error(`${label}: no receipt after 10 minutes, check ${tx.hash} in the explorer`);
}

async function deploy(admin, { customer, provider, arbiter }) {
  if (new Set([customer, provider, arbiter].map((address) => address.toLowerCase())).size !== 3) {
    throw new Error("Customer, provider, and arbiter must be distinct accounts");
  }
  const owner = await admin.getAddress();
  let nonce = await ethers.provider.getTransactionCount(owner, "pending");
  const next = () => ({ nonce: nonce++ });
  const create = async (name, args) => {
    const contract = await ethers.deployContract(name, args, { signer: admin, ...next() });
    await mined(name, contract.deploymentTransaction());
    return contract;
  };

  const token = await create("ServiceToken", [owner, ethers.parseEther("100000")]);
  const registry = await create("ServiceRegistry", [owner]);
  const escrow = await create("EquipmentEscrow", [await token.getAddress(), await registry.getAddress(), owner]);
  const roles = [
    ["CUSTOMER_ROLE", customer],
    ["PROVIDER_ROLE", provider],
    ["ARBITER_ROLE", arbiter],
    ["RECORDER_ROLE", await escrow.getAddress()],
  ];
  for (const [role, account] of roles) {
    await mined(`grant ${role}`, await registry.grantRole(ethers.id(role), account, next()));
  }
  await mined("transfer 1000 SVC", await token.transfer(customer, ethers.parseEther("1000"), next()));
  return { token, registry, escrow };
}

module.exports = { deploy };
