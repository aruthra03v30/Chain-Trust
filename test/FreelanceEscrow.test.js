const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("FreelanceEscrow", function () {
  async function deployFundedEscrow() {
    const [client, freelancer, other] = await ethers.getSigners();
    const Escrow = await ethers.getContractFactory("FreelanceEscrow");
    const amount = ethers.parseEther("1");
    const latest = await ethers.provider.getBlock("latest");
    const deadline = latest.timestamp + 3600;
    const escrow = await Escrow.deploy(freelancer.address, deadline, { value: amount });
    return { escrow, client, freelancer, other, amount, deadline };
  }

  it("holds the funded amount until the client releases it", async function () {
    const { escrow, client, freelancer, amount } = await deployFundedEscrow();
    expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(amount);
    await expect(escrow.connect(client).release())
      .to.emit(escrow, "PaymentReleased").withArgs(freelancer.address, amount);
    expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(0n);
    expect(await escrow.status()).to.equal(1);
  });

  it("prevents a non-client from releasing funds", async function () {
    const { escrow, other } = await deployFundedEscrow();
    await expect(escrow.connect(other).release()).to.be.revertedWithCustomError(escrow, "OnlyClient");
  });

  it("allows the client to reclaim funds after the deadline", async function () {
    const { escrow, client, amount, deadline } = await deployFundedEscrow();
    await ethers.provider.send("evm_setNextBlockTimestamp", [deadline]);
    await ethers.provider.send("evm_mine");
    await expect(escrow.connect(client).refundAfterDeadline())
      .to.emit(escrow, "PaymentRefunded").withArgs(client.address, amount);
    expect(await ethers.provider.getBalance(await escrow.getAddress())).to.equal(0n);
    expect(await escrow.status()).to.equal(2);
  });

  it("prevents refund before the deadline", async function () {
    const { escrow, client } = await deployFundedEscrow();
    await expect(escrow.connect(client).refundAfterDeadline())
      .to.be.revertedWithCustomError(escrow, "DeadlineNotReached");
  });
});
