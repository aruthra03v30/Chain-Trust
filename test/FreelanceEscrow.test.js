
const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("FreelanceEscrow", function () {
  async function deployFundedEscrow() {
    const [client, freelancer, arbiter, other] =
      await ethers.getSigners();

    const Escrow = await ethers.getContractFactory("FreelanceEscrow");

    const amount = ethers.parseEther("1");
    const latest = await ethers.provider.getBlock("latest");
    const deadline = latest.timestamp + 3600;

    const escrow = await Escrow.deploy(
      freelancer.address,
      arbiter.address,
      deadline,
      { value: amount }
    );

    await escrow.waitForDeployment();

    return {
      escrow,
      client,
      freelancer,
      arbiter,
      other,
      amount,
      deadline
    };
  }

  it("holds funds until the client releases payment", async function () {
    const { escrow, client, freelancer, amount } =
      await deployFundedEscrow();

    expect(
      await ethers.provider.getBalance(await escrow.getAddress())
    ).to.equal(amount);

    await expect(escrow.connect(client).release())
      .to.emit(escrow, "PaymentReleased")
      .withArgs(freelancer.address, amount);

    expect(
      await ethers.provider.getBalance(await escrow.getAddress())
    ).to.equal(0n);

    expect(await escrow.status()).to.equal(2);
  });

  it("prevents a non-client from releasing funds", async function () {
    const { escrow, other } = await deployFundedEscrow();

    await expect(
      escrow.connect(other).release()
    ).to.be.revertedWithCustomError(escrow, "OnlyClient");
  });

  it("allows refund after the deadline", async function () {
    const { escrow, client, amount, deadline } =
      await deployFundedEscrow();

    await ethers.provider.send("evm_setNextBlockTimestamp", [deadline]);
    await ethers.provider.send("evm_mine");

    await expect(escrow.connect(client).refundAfterDeadline())
      .to.emit(escrow, "PaymentRefunded")
      .withArgs(client.address, amount);

    expect(
      await ethers.provider.getBalance(await escrow.getAddress())
    ).to.equal(0n);

    expect(await escrow.status()).to.equal(3);
  });

  it("prevents refund before the deadline", async function () {
    const { escrow, client } = await deployFundedEscrow();

    await expect(
      escrow.connect(client).refundAfterDeadline()
    ).to.be.revertedWithCustomError(escrow, "DeadlineNotReached");
  });

  it("allows the client to raise a dispute", async function () {
    const { escrow, client } = await deployFundedEscrow();

    await expect(
      escrow.connect(client).raiseDispute("Work quality issue")
    )
      .to.emit(escrow, "DisputeRaised")
      .withArgs(client.address, "Work quality issue");

    expect(await escrow.status()).to.equal(1);
  });

  it("allows the freelancer to raise a dispute", async function () {
    const { escrow, freelancer } = await deployFundedEscrow();

    await escrow.connect(freelancer).raiseDispute("Payment issue");

    expect(await escrow.status()).to.equal(1);
  });

  it("prevents an unrelated wallet from raising a dispute", async function () {
    const { escrow, other } = await deployFundedEscrow();

    await expect(
      escrow.connect(other).raiseDispute("Unauthorized")
    ).to.be.revertedWithCustomError(escrow, "OnlyParty");
  });

  it("prevents payment release while disputed", async function () {
    const { escrow, client } = await deployFundedEscrow();

    await escrow.connect(client).raiseDispute("Work issue");

    await expect(
      escrow.connect(client).release()
    ).to.be.revertedWithCustomError(escrow, "InvalidStatus");
  });

  it("prevents unauthorized dispute resolution", async function () {
    const { escrow, client, other } = await deployFundedEscrow();

    await escrow.connect(client).raiseDispute("Work issue");

    await expect(
      escrow.connect(other).resolveDispute(true)
    ).to.be.revertedWithCustomError(escrow, "OnlyArbiter");
  });

  it("allows the arbiter to release payment to freelancer", async function () {
    const { escrow, client, arbiter, freelancer, amount } =
      await deployFundedEscrow();

    await escrow.connect(client).raiseDispute("Review required");

    await expect(
      escrow.connect(arbiter).resolveDispute(true)
    )
      .to.emit(escrow, "DisputeResolved")
      .withArgs(arbiter.address, true);

    expect(await escrow.status()).to.equal(2);

    expect(
      await ethers.provider.getBalance(await escrow.getAddress())
    ).to.equal(0n);
  });

  it("allows the arbiter to refund the client", async function () {
    const { escrow, client, arbiter, amount } =
      await deployFundedEscrow();

    await escrow.connect(client).raiseDispute("Work not completed");

    await expect(
      escrow.connect(arbiter).resolveDispute(false)
    )
      .to.emit(escrow, "DisputeResolved")
      .withArgs(arbiter.address, false);

    expect(await escrow.status()).to.equal(3);

    expect(
      await ethers.provider.getBalance(await escrow.getAddress())
    ).to.equal(0n);
  });

  it("prevents dispute resolution when no dispute exists", async function () {
    const { escrow, arbiter } = await deployFundedEscrow();

    await expect(
      escrow.connect(arbiter).resolveDispute(true)
    ).to.be.revertedWithCustomError(escrow, "InvalidStatus");
  });
});
