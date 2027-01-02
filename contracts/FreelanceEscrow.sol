
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title CHAIN TRUST Freelance Escrow
/// @notice ETH escrow with arbiter-based dispute resolution.
/// @dev Educational project. Not professionally audited.
contract FreelanceEscrow {
    address public immutable client;
    address payable public immutable freelancer;
    address public immutable arbiter;

    uint256 public immutable deadline;
    uint256 public immutable amount;

    enum Status {
        Funded,
        Disputed,
        Released,
        Refunded
    }

    Status public status;

    error InvalidFreelancer();
    error InvalidArbiter();
    error InvalidDeadline();
    error OnlyClient();
    error OnlyFreelancer();
    error OnlyParty();
    error OnlyArbiter();
    error InvalidStatus();
    error DeadlineNotReached();
    error TransferFailed();

    event DisputeRaised(address indexed raisedBy, string reason);
    event DisputeResolved(address indexed arbiter, bool releasedToFreelancer);
    event PaymentReleased(address indexed freelancer, uint256 amount);
    event PaymentRefunded(address indexed client, uint256 amount);

    constructor(
        address payable freelancerAddress,
        address arbiterAddress,
        uint256 deadlineTimestamp
    ) payable {
        if (
            freelancerAddress == address(0) ||
            freelancerAddress == msg.sender
        ) revert InvalidFreelancer();

        if (
            arbiterAddress == address(0) ||
            arbiterAddress == msg.sender ||
            arbiterAddress == freelancerAddress
        ) revert InvalidArbiter();

        if (deadlineTimestamp <= block.timestamp) revert InvalidDeadline();

        require(msg.value > 0, "Escrow must be funded");

        client = msg.sender;
        freelancer = freelancerAddress;
        arbiter = arbiterAddress;
        deadline = deadlineTimestamp;
        amount = msg.value;
        status = Status.Funded;
    }

    function raiseDispute(string calldata reason) external {
        if (
            msg.sender != client &&
            msg.sender != freelancer
        ) revert OnlyParty();

        if (status != Status.Funded) revert InvalidStatus();

        require(bytes(reason).length > 0, "Reason required");

        status = Status.Disputed;

        emit DisputeRaised(msg.sender, reason);
    }

    function resolveDispute(bool releaseToFreelancer) external {
        if (msg.sender != arbiter) revert OnlyArbiter();

        if (status != Status.Disputed) revert InvalidStatus();

        if (releaseToFreelancer) {
            status = Status.Released;

            (bool sent, ) = freelancer.call{value: amount}("");
            if (!sent) revert TransferFailed();

            emit PaymentReleased(freelancer, amount);
        } else {
            status = Status.Refunded;

            (bool sent, ) = payable(client).call{value: amount}("");
            if (!sent) revert TransferFailed();

            emit PaymentRefunded(client, amount);
        }

        emit DisputeResolved(arbiter, releaseToFreelancer);
    }

    function release() external {
        if (msg.sender != client) revert OnlyClient();

        if (status != Status.Funded) revert InvalidStatus();

        status = Status.Released;

        (bool sent, ) = freelancer.call{value: amount}("");
        if (!sent) revert TransferFailed();

        emit PaymentReleased(freelancer, amount);
    }

    function refundAfterDeadline() external {
        if (msg.sender != client) revert OnlyClient();

        if (status != Status.Funded) revert InvalidStatus();

        if (block.timestamp < deadline) revert DeadlineNotReached();

        status = Status.Refunded;

        (bool sent, ) = payable(client).call{value: amount}("");
        if (!sent) revert TransferFailed();

        emit PaymentRefunded(client, amount);
    }
}
