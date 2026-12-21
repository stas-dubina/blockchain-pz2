const { expect } = require("chai");
const { ethers } = require("hardhat");

const passport = ethers.id("PUMP-17");
const report = ethers.id("PUMP-17: заміна підшипника");
const amount = ethers.parseEther("25");

describe("Reentrancy attack on withdraw", () => {
  let token, escrow, attacker;

  async function prepare(contractName) {
    const [admin, customer, provider, arbiter] = await ethers.getSigners();
    token = await ethers.deployContract("CallbackToken", [admin.address, ethers.parseEther("100000")]);
    const registry = await ethers.deployContract("ServiceRegistry", [admin.address]);
    escrow = await ethers.deployContract(contractName, [
      await token.getAddress(), await registry.getAddress(), admin.address,
    ]);
    attacker = await ethers.deployContract("WithdrawAttacker", [await escrow.getAddress()]);

    await registry.grantRole(await registry.CUSTOMER_ROLE(), customer.address);
    await registry.grantRole(await registry.PROVIDER_ROLE(), provider.address);
    await registry.grantRole(await registry.PROVIDER_ROLE(), await attacker.getAddress());
    await registry.grantRole(await registry.ARBITER_ROLE(), arbiter.address);
    await token.transfer(customer.address, amount * 4n);
    await token.connect(customer).approve(await escrow.getAddress(), amount * 4n);

    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 600;
    const fund = (recipient) => escrow.connect(customer).fund(recipient, arbiter.address, passport, amount, deadline);
    await fund(await attacker.getAddress());
    for (let order = 0; order < 3; ++order) await fund(provider.address);

    await attacker.deliver(1, report);
    await escrow.connect(customer).approve(1);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(amount * 4n);
    expect(await escrow.claimable(await attacker.getAddress())).to.equal(amount);
  }

  const attack = (name) => attacker.attack(escrow.interface.getFunction(name).selector);

  it("steals the deposits of other orders through the vulnerable copy", async () => {
    await prepare("VulnerableEscrow");
    await attack("withdrawUnsafe");
    expect(await token.balanceOf(await attacker.getAddress())).to.equal(amount * 4n);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
  });

  it("fails against the real contract and leaves every deposit in place", async () => {
    await prepare("EquipmentEscrow");
    await expect(attack("withdraw")).to.be.revertedWithCustomError(escrow, "ReentrancyGuardReentrantCall");
    expect(await token.balanceOf(await attacker.getAddress())).to.equal(0);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(amount * 4n);
    expect(await escrow.claimable(await attacker.getAddress())).to.equal(amount);
  });
});
