const { mkdirSync, writeFileSync } = require("node:fs");
const { ethers, network, run } = require("hardhat");
const { deploy } = require("./deployments.cjs");

async function main() {
  const [admin, customerLocal, providerLocal, arbiterLocal] = await ethers.getSigners();
  if (!admin) throw new Error("Deployment signer unavailable");
  const onSepolia = network.name === "sepolia";
  const customer = onSepolia ? process.env.CUSTOMER_ADDRESS : customerLocal?.address;
  const provider = onSepolia ? process.env.PROVIDER_ADDRESS : providerLocal?.address;
  const arbiter = onSepolia ? process.env.ARBITER_ADDRESS : arbiterLocal?.address;
  for (const [name, value] of Object.entries({ customer, provider, arbiter })) {
    if (!ethers.isAddress(value) || value === ethers.ZeroAddress) throw new Error(`Set a valid ${name} address`);
  }
  const deployed = await deploy(admin, { customer, provider, arbiter });
  const { chainId } = await ethers.provider.getNetwork();
  const owner = await admin.getAddress();
  const token = await deployed.token.getAddress();
  const registry = await deployed.registry.getAddress();
  const escrow = await deployed.escrow.getAddress();
  const result = { chainId: Number(chainId), token, registry, escrow, customer, provider, arbiter };
  mkdirSync("public/deployments", { recursive: true });
  writeFileSync(`public/deployments/${chainId}.json`, JSON.stringify(result, null, 2) + "\n");
  console.log(result);

  if (onSepolia) {
    const parameters = [
      [token, [owner, ethers.parseEther("100000")]],
      [registry, [owner]],
      [escrow, [token, registry, owner]],
    ];
    for (const [address, constructorArguments] of parameters) {
      await verify(address, constructorArguments);
    }
  }
}

async function verify(address, constructorArguments) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await run("verify:verify", { address, constructorArguments });
      return;
    } catch (error) {
      if (/already verified/i.test(error.message)) return;
      console.log(`Verification of ${address}, attempt ${attempt}: ${error.message.split("\n")[0]}`);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 15000));
    }
  }
  console.log(`Run later: npx.cmd hardhat verify --network sepolia ${address} ${constructorArguments.join(" ")}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
