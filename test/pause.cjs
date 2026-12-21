const { expect } = require("chai");
const { ethers } = require("hardhat");
const { deploy } = require("../scripts/deployments.cjs");

const report = ethers.id("PUMP-17: заміна підшипника");

describe("Emergency pause", () => {
  let escrow, customer, provider, arbiter, outsider;

  beforeEach(async () => {
    const [admin, ...accounts] = await ethers.getSigners();
    [customer, provider, arbiter, outsider] = accounts;
    const contracts = await deploy(admin, {
      customer: customer.address, provider: provider.address, arbiter: arbiter.address,
    });
    escrow = contracts.escrow;
    const amount = ethers.parseEther("25");
    await contracts.token.connect(customer).approve(await escrow.getAddress(), amount * 3n);
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 600;
    for (let order = 0; order < 3; ++order) {
      await escrow.connect(customer)
        .fund(provider.address, arbiter.address, ethers.id("PUMP-17"), amount, deadline);
    }
    await escrow.connect(provider).deliver(2, report);
    await escrow.connect(provider).deliver(3, report);
    await escrow.connect(customer).dispute(3);
    await escrow.pause();
  });

  it("blocks every order transition", async () => {
    for (const call of [
      () => escrow.connect(provider).deliver(1, report),
      () => escrow.connect(customer).approve(2),
      () => escrow.connect(customer).dispute(2),
      () => escrow.connect(arbiter).resolve(3, true),
      () => escrow.settleExpired(1),
    ]) await expect(call()).to.be.revertedWithCustomError(escrow, "EnforcedPause");
  });

  it("lets only the administrator resume operations", async () => {
    await expect(escrow.connect(outsider).unpause())
      .to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await escrow.unpause();
    await expect(escrow.connect(arbiter).resolve(3, true)).to.emit(escrow, "OrderSettled");
  });
});
