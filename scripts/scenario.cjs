const assert = require("node:assert/strict");
const { ethers, network } = require("hardhat");

async function scenario({ escrow, token, registry, admin, customer, provider, arbiter }) {
  const amount = ethers.parseEther("25");
  const account = await escrow.getAddress();
  const gas = {};
  const record = async (name, transaction) => {
    const receipt = await (await transaction).wait();
    gas[name] = Number(receipt.gasUsed);
  };
  const report = ethers.id("PUMP-17 / заміна підшипника");
  const passport = ethers.id("PUMP-17");
  const deadline = (await ethers.provider.getBlock("latest")).timestamp + 600;
  const fund = (due = deadline) =>
    escrow.connect(customer).fund(provider.address, arbiter.address, passport, amount, due);

  await record("ERC20.approve", token.connect(customer).approve(account, amount * 3n));
  await record("fund", fund());
  await record("deliver", escrow.connect(provider).deliver(1, report));
  await record("approve", escrow.connect(customer).approve(1));
  await record("withdraw", escrow.connect(provider).withdraw());
  await record("syncReputation", escrow.connect(provider).syncReputation(1));
  assert.equal(await token.balanceOf(provider.address), amount);
  assert.equal(await registry.completedServices(provider.address), 1n);

  await (await fund()).wait();
  await (await escrow.connect(provider).deliver(2, report)).wait();
  await record("dispute", escrow.connect(customer).dispute(2));
  await record("resolve", escrow.connect(arbiter).resolve(2, false));
  assert.equal(await escrow.claimable(customer.address), amount);
  await (await escrow.connect(customer).withdraw()).wait();

  await (await fund()).wait();
  await network.provider.send("evm_setNextBlockTimestamp", [deadline]);
  await record("settleExpired", escrow.settleExpired(3));
  assert.equal(await escrow.claimable(customer.address), amount);
  await (await escrow.connect(customer).withdraw()).wait();
  await record("pause", escrow.connect(admin).pause());
  await record("unpause", escrow.connect(admin).unpause());
  assert.equal(await token.balanceOf(account), 0n);
  const reputation = await registry.completedServices(provider.address);
  return {
    gas, passport: "PUMP-17", customer: customer.address, provider: provider.address, arbiter: arbiter.address,
    payment: format(await token.balanceOf(provider.address)), refunds: "50 SVC", reputation: Number(reputation),
    states: ["Оплату зараховано", "Повернення після спору", "Повернення після дедлайну"],
  };
}

const format = (value) => `${ethers.formatEther(value)} SVC`;

module.exports = { scenario };
