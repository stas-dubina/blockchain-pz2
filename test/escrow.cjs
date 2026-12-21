const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { deploy } = require("../scripts/deployments.cjs");

const passport = ethers.id("PUMP-17");
const report = ethers.id("PUMP-17: заміна підшипника");
const amount = ethers.parseEther("25");
const Status = { funded: 1, delivered: 2, disputed: 3, released: 4, refunded: 5 };

describe("EquipmentEscrow", () => {
  let admin, customer, provider, arbiter, outsider, escrow, token, registry, deadline;
  const time = () => ethers.provider.getBlock("latest").then(({ timestamp }) => timestamp);
  const at = (timestamp) => network.provider.send("evm_setNextBlockTimestamp", [Number(timestamp)]);
  const fund = (overrides = {}) => escrow.connect(overrides.by ?? customer).fund(
    overrides.provider ?? provider.address, overrides.arbiter ?? arbiter.address,
    overrides.passport ?? passport, overrides.amount ?? amount, overrides.deadline ?? deadline,
  );
  const deliver = () => escrow.connect(provider).deliver(1, report);

  beforeEach(async () => {
    [admin, customer, provider, arbiter, outsider] = await ethers.getSigners();
    ({ escrow, token, registry } = await deploy(admin, {
      customer: customer.address, provider: provider.address, arbiter: arbiter.address,
    }));
    await token.connect(customer).approve(await escrow.getAddress(), amount * 4n);
    deadline = (await time()) + 600;
  });

  it("deploys a fixed ERC-20 supply", async () => {
    expect(await token.symbol()).to.equal("SVC");
    expect(await token.totalSupply()).to.equal(ethers.parseEther("100000"));
  });
  it("rejects invalid escrow configuration", async () => {
    const factory = await ethers.getContractFactory("EquipmentEscrow");
    await expect(factory.deploy(outsider.address, await registry.getAddress(), admin.address))
      .to.be.revertedWithCustomError(factory, "InvalidConfiguration");
    await expect(factory.deploy(await token.getAddress(), outsider.address, admin.address))
      .to.be.revertedWithCustomError(factory, "InvalidConfiguration");
    await expect(factory.deploy(await token.getAddress(), await registry.getAddress(), ethers.ZeroAddress))
      .to.be.revertedWithCustomError(factory, "InvalidConfiguration");
  });
  it("rejects a zero registry administrator", async () => {
    const factory = await ethers.getContractFactory("ServiceRegistry");
    await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "InvalidAdmin");
  });
  it("funds an order with a signed token allowance and logs it", async () => {
    await expect(fund()).to.emit(escrow, "OrderFunded").withArgs(1, customer.address, provider.address, passport, amount);
    const order = await escrow.getOrder(1);
    expect(order.status).to.equal(Status.funded);
    expect(order.passportId).to.equal(passport);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(amount);
  });
  it("rolls back funding when the allowance is insufficient", async () => {
    await token.connect(customer).approve(await escrow.getAddress(), 0);
    await expect(fund()).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
    expect(await escrow.orderCount()).to.equal(0);
  });
  it("rejects zero and duplicate participant addresses", async () => {
    for (const arguments_ of [
      { provider: ethers.ZeroAddress }, { arbiter: ethers.ZeroAddress }, { provider: customer.address },
      { arbiter: customer.address }, { arbiter: provider.address },
    ]) await expect(fund(arguments_)).to.be.revertedWithCustomError(escrow, "InvalidParticipants");
  });
  it("rejects the zero deposit amount", async () => {
    await expect(fund({ amount: 0 })).to.be.revertedWithCustomError(escrow, "InvalidAmount");
  });
  it("requires a nonzero passport identifier", async () => {
    await expect(fund({ passport: ethers.ZeroHash })).to.be.revertedWithCustomError(escrow, "InvalidPassport");
  });
  it("requires a future delivery deadline", async () => {
    await expect(fund({ deadline: await time() })).to.be.revertedWithCustomError(escrow, "InvalidDeadline");
  });
  it("rejects unregistered customers", async () => {
    await expect(fund({ by: outsider })).to.be.revertedWithCustomError(escrow, "MissingRole");
  });
  it("rejects unregistered providers", async () => {
    await expect(fund({ provider: outsider.address })).to.be.revertedWithCustomError(escrow, "MissingRole");
  });
  it("rejects unregistered arbiters", async () => {
    await expect(fund({ arbiter: outsider.address })).to.be.revertedWithCustomError(escrow, "MissingRole");
  });
  it("rejects an unknown order", async () => {
    await expect(escrow.getOrder(1)).to.be.revertedWithCustomError(escrow, "UnknownOrder");
  });
  it("paginates orders and returns a cursor", async () => {
    await fund();
    await fund();
    const [page, cursor] = await escrow.listOrders(0, 1);
    expect(page).to.have.length(1);
    expect(page[0].passportId).to.equal(passport);
    expect(cursor).to.equal(1);
    expect((await escrow.listOrders(1, 5))[0]).to.have.length(1);
    expect((await escrow.listOrders(2, 1))[0]).to.have.length(0);
  });
  it("rejects an out-of-range page request", async () => {
    for (const [offset, size] of [[0, 0], [0, 26], [1, 1]]) {
      await expect(escrow.listOrders(offset, size)).to.be.revertedWithCustomError(escrow, "InvalidPage");
    }
  });
  it("records completed work one second before the delivery deadline", async () => {
    await fund();
    await at(deadline - 1);
    const review = BigInt(deadline - 1) + await escrow.REVIEW_WINDOW();
    await expect(deliver()).to.emit(escrow, "WorkDelivered").withArgs(1, report, review);
    expect((await escrow.getOrder(1)).serviceReport).to.equal(report);
  });
  it("rejects delivery at the deadline", async () => {
    await fund();
    await at(deadline);
    await expect(deliver()).to.be.revertedWithCustomError(escrow, "DeadlinePassed");
  });
  it("rejects delivery by an unassigned account", async () => {
    await fund();
    await expect(escrow.connect(outsider).deliver(1, report)).to.be.revertedWithCustomError(escrow, "WrongActor");
  });
  it("rejects an empty work report", async () => {
    await fund();
    await expect(escrow.connect(provider).deliver(1, ethers.ZeroHash))
      .to.be.revertedWithCustomError(escrow, "InvalidReport");
  });
  it("rejects approval before delivery", async () => {
    await fund();
    await expect(escrow.connect(customer).approve(1)).to.be.revertedWithCustomError(escrow, "InvalidState");
  });
  it("accepts approval and credits provider without pushing tokens", async () => {
    await fund();
    await deliver();
    await expect(escrow.connect(customer).approve(1))
      .to.emit(escrow, "OrderSettled").withArgs(1, provider.address, Status.released, amount);
    expect(await token.balanceOf(provider.address)).to.equal(0);
    expect(await escrow.claimable(provider.address)).to.equal(amount);
  });
  it("rejects approval by the provider", async () => {
    await fund();
    await deliver();
    await expect(escrow.connect(provider).approve(1)).to.be.revertedWithCustomError(escrow, "WrongActor");
  });
  it("rejects approval at the review deadline", async () => {
    await fund();
    await deliver();
    await at((await escrow.getOrder(1)).reviewDeadline);
    await expect(escrow.connect(customer).approve(1)).to.be.revertedWithCustomError(escrow, "DeadlinePassed");
  });
  it("opens a dispute for either participant", async () => {
    await fund();
    await fund();
    await deliver();
    await escrow.connect(provider).deliver(2, report);
    await expect(escrow.connect(customer).dispute(1)).to.emit(escrow, "DisputeOpened").withArgs(1, customer.address);
    await expect(escrow.connect(provider).dispute(2)).to.emit(escrow, "DisputeOpened").withArgs(2, provider.address);
  });
  it("rejects a dispute from outside the order", async () => {
    await fund();
    await deliver();
    await expect(escrow.connect(outsider).dispute(1)).to.be.revertedWithCustomError(escrow, "WrongActor");
  });
  it("rejects a dispute after review ends", async () => {
    await fund();
    await deliver();
    await at((await escrow.getOrder(1)).reviewDeadline + 1n);
    await expect(escrow.connect(customer).dispute(1)).to.be.revertedWithCustomError(escrow, "DeadlinePassed");
  });
  it("denies unauthorized arbitration and allows a refund by the assigned arbiter", async () => {
    await fund();
    await deliver();
    await escrow.connect(customer).dispute(1);
    await expect(escrow.connect(outsider).resolve(1, true)).to.be.revertedWithCustomError(escrow, "WrongActor");
    expect(await escrow.claimable(outsider.address)).to.equal(0);
    await expect(escrow.connect(arbiter).resolve(1, false))
      .to.emit(escrow, "OrderSettled").withArgs(1, customer.address, Status.refunded, amount);
  });
  it("lets the arbiter release disputed payment to the provider", async () => {
    await fund();
    await deliver();
    await escrow.connect(provider).dispute(1);
    await escrow.connect(arbiter).resolve(1, true);
    expect(await escrow.claimable(provider.address)).to.equal(amount);
  });
  it("refunds undelivered work at the delivery deadline", async () => {
    await fund();
    await expect(escrow.settleExpired(1)).to.be.revertedWithCustomError(escrow, "DeadlinePending");
    await at(deadline);
    await escrow.settleExpired(1);
    expect((await escrow.getOrder(1)).status).to.equal(Status.refunded);
  });
  it("releases undisputed work at the review deadline", async () => {
    await fund();
    await deliver();
    await expect(escrow.settleExpired(1)).to.be.revertedWithCustomError(escrow, "DeadlinePending");
    await at((await escrow.getOrder(1)).reviewDeadline);
    await escrow.settleExpired(1);
    expect((await escrow.getOrder(1)).status).to.equal(Status.released);
  });
  it("does not settle disputed orders on timeout", async () => {
    await fund();
    await deliver();
    await escrow.connect(customer).dispute(1);
    await expect(escrow.settleExpired(1)).to.be.revertedWithCustomError(escrow, "InvalidState");
  });
  it("credits withdrawals once and rejects a second withdrawal", async () => {
    await fund();
    await deliver();
    await escrow.connect(customer).approve(1);
    await expect(escrow.connect(provider).withdraw()).to.emit(escrow, "Withdrawal").withArgs(provider.address, amount);
    expect(await token.balanceOf(provider.address)).to.equal(amount);
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(0);
    await expect(escrow.connect(provider).withdraw()).to.be.revertedWithCustomError(escrow, "NothingToWithdraw");
  });
  it("pauses transitions without locking already credited withdrawals", async () => {
    await fund();
    await deliver();
    await escrow.connect(customer).approve(1);
    await expect(escrow.connect(outsider).pause()).to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.pause()).to.emit(escrow, "Paused");
    await expect(fund()).to.be.revertedWithCustomError(escrow, "EnforcedPause");
    await expect(escrow.connect(provider).withdraw()).to.emit(escrow, "Withdrawal");
    await expect(escrow.unpause()).to.emit(escrow, "Unpaused");
    await fund();
  });
  it("records provider reputation once after settlement", async () => {
    await fund();
    await expect(escrow.syncReputation(1)).to.be.revertedWithCustomError(escrow, "InvalidState");
    await deliver();
    await escrow.connect(customer).approve(1);
    await expect(escrow.syncReputation(1)).to.emit(escrow, "ReputationRecorded").withArgs(1, provider.address)
      .and.to.emit(registry, "ServiceRecorded").withArgs(provider.address, 1);
    await expect(escrow.syncReputation(1)).to.be.revertedWithCustomError(escrow, "AlreadyRecorded");
    await expect(registry.connect(outsider).recordCompletion(outsider.address))
      .to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
  });
});
