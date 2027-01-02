const fs = require("node:fs");
const path = require("node:path");

const artifactPath = path.join(
    __dirname,
    "..",
    "artifacts",
    "contracts",
    "FreelanceEscrow.sol",
    "FreelanceEscrow.json"
);
const outputPath = path.join(
    __dirname,
    "..",
    "frontend",
    "contract-artifact.json"
);

const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
if (
    !Array.isArray(artifact.abi) ||
    typeof artifact.bytecode !== "string" ||
    !artifact.bytecode.startsWith("0x") ||
    artifact.bytecode === "0x"
) {
    throw new Error("The compiled FreelanceEscrow artifact is incomplete.");
}

fs.writeFileSync(
    outputPath,
    JSON.stringify({
        contractName: artifact.contractName,
        abi: artifact.abi,
        bytecode: artifact.bytecode
    }, null, 2) + "\n"
);

console.log(`Wrote frontend escrow artifact to ${outputPath}`);
