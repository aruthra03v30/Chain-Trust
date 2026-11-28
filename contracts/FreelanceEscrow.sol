// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title FreelanceEscrow
/// @notice Educational ETH escrow: client funds a job, approves release, or reclaims after deadline.
/// @dev Not audited. Do not use with real funds without a professional security review.
contract FreelanceEscrow {
    address public immutable client;
    address payable public immutable freelancer;
    uint256 public immutable deadline;
    uint256 public immutable amount;

    enum Status { Funded, Released, Refunded }
    Status public status;

    error InvalidFreelancer();
    error InvalidDeadline();
    error OnlyClient();
    error OnlyFreelancer();
    error InvalidStatus();
    error DeadlineNotReached();
    error TransferFailed();

    event PaymentReleased(address indexed freelancer, uint256 amount);
    event PaymentRefunded(address indexed client, uint256 amount);

    constructor(address payable freelancerAddress, uint256 deadlineTimestamp) payable {
        if (freelancerAddress == address(0) || freelancerAddress == msg.sender) revert InvalidFreelancer();
        if (deadlineTimestamp <= block.timestamp) revert InvalidDeadline();
        require(msg.value > 0, "Escrow must be funded");
        client = msg.sender;
        freelancer = freelancerAddress;
        deadline = deadlineTimestamp;
        amount = msg.value;
        status = Status.Funded;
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
