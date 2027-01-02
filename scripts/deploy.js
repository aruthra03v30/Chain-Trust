const hre = require("hardhat");

async function main() {
    const [client] = await hre.ethers.getSigners();

    const freelancerAddress = "0x3a1024C1d1D533fb158D74ce708568d98970E34a";
    const arbiterAddress = "0x4e7f116Afe02FcDdB044086bF19E3F0997c89704";

    // Contract deadline: 24 hours from deployment
    const deadline = Math.floor(Date.now() / 1000) + (24 * 60 * 60);

    // Small Sepolia test deposit
    const escrowAmount = hre.ethers.parseEther("0.001");

    const Escrow = await hre.ethers.getContractFactory("FreelanceEscrow");

    const escrow = await Escrow.deploy(
        freelancerAddress,
        arbiterAddress,
        deadline,
        { value: escrowAmount }
    );

    await escrow.waitForDeployment();

    console.log("CHAIN TRUST DEPLOYED SUCCESSFULLY!");
    console.log("Contract Address:", await escrow.getAddress());
    console.log("Client Address:", client.address);
    console.log("Freelancer Address:", freelancerAddress);
    console.log("Arbiter Address:", arbiterAddress);
    console.log("Escrow Amount: 0.001 SepoliaETH");
    console.log("Network: Ethereum Sepolia");
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});