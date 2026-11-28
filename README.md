# CHAIN TRUST — Freelance Escrow Demonstration

CHAIN TRUST explores how a smart contract can hold a client's payment until a freelance delivery is approved.

## Runnable smart-contract implementation

This repository now includes an educational Solidity escrow contract and automated Hardhat tests.

### Contract behaviour
1. The client deploys the contract and deposits ETH.
2. The client can approve and release the funds to the freelancer.
3. If the deadline passes while funds remain locked, the client can reclaim the deposit.
4. Contract state and emitted events record whether funds were released or refunded.

### Important scope and safety limitations
- This is a minimal learning/demo contract, not a complete freelance marketplace.
- It does not implement milestone payments, arbitration, dispute resolution, identity checks, or a frontend wallet connection.
- The included tests run on Hardhat's local development network; this does not mean the contract has been deployed to Sepolia or audited.
- **Do not deposit real funds.** Smart contracts can contain vulnerabilities. Obtain an independent professional audit before any real-world use.

## Run locally

Requires Node.js 20 or newer.

```bash
git clone https://github.com/aruthra03v30/Chain-Trust.git
cd Chain-Trust
npm install
npm test
```

Compile the contract:

```bash
npm run compile
```

## Project structure
- `contracts/FreelanceEscrow.sol` — escrow smart contract.
- `test/FreelanceEscrow.test.js` — automated contract tests.
- `hardhat.config.js` — local Hardhat configuration.
- `.github/workflows/contract-tests.yml` — CI test workflow.
- `ChainTrust.Slot No 16.pptx` — original project presentation.

## Technologies
Solidity, Ethereum Virtual Machine (EVM), Hardhat, JavaScript, Node.js.

## Project demo concept
[Open the existing project demo](https://blockchain-freelance-4zk4.bolt.host)

## Author
**Aruthra V S** · [GitHub profile](https://github.com/aruthra03v30)
