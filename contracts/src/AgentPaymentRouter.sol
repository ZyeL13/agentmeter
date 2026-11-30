// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AgentSpendingPolicy} from "./AgentSpendingPolicy.sol";

/// @notice Minimal EIP-3009 interface (USDC-style FiatToken).
interface IEIP3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title AgentPaymentRouter
/// @notice Settles agent -> provider stablecoin payments under a spending
///         policy. Two settlement paths:
///         1. pay(): agent (msg.sender) has approved the router; the router
///            pulls via transferFrom and forwards to the provider.
///         2. payWithAuthorization(): anyone (a relayer) submits an EIP-3009
///            ReceiveWithAuthorization signed by the agent. The signed nonce
///            MUST equal keccak256(abi.encode(paymentId)), binding the
///            signature to exactly one paymentId (aevum-starter-kit pattern),
///            and receiveWithAuthorization (not transferWithAuthorization)
///            means only this router can pull the funds, so the signature
///            cannot be front-run into a plain transfer.
///         Each paymentId settles exactly once. Settlement is recorded
///         on-chain and emitted; the backend verifies the PaymentSettled
///         event + Transfer events via RPC before releasing a service.
contract AgentPaymentRouter is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Settlement {
        address agent;
        address provider;
        bytes32 serviceId;
        address token;
        uint256 amount;
        bytes32 requestHash;
        uint256 timestamp;
        bool settled;
    }

    struct Authorization {
        address from;
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    error ZeroAddress();
    error ZeroAmount();
    error PaymentAlreadySettled();
    error PaymentExpired();
    error TokenNotAllowed();
    error SpendDenied(string reason);
    error InvalidAuthorizationNonce();

    event PaymentSettled(
        bytes32 indexed paymentId,
        address indexed agent,
        address indexed provider,
        bytes32 serviceId,
        address token,
        uint256 amount,
        bytes32 requestHash,
        uint256 timestamp
    );
    event TokenAllowlistUpdated(address indexed token, bool allowed);

    AgentSpendingPolicy public immutable policy;
    mapping(address => bool) public allowedTokens;
    mapping(bytes32 => Settlement) private _settlements;

    constructor(address policy_, address initialToken) Ownable(msg.sender) {
        if (policy_ == address(0) || initialToken == address(0)) revert ZeroAddress();
        policy = AgentSpendingPolicy(policy_);
        allowedTokens[initialToken] = true;
        emit TokenAllowlistUpdated(initialToken, true);
    }

    function setTokenAllowed(address token, bool allowed) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        allowedTokens[token] = allowed;
        emit TokenAllowlistUpdated(token, allowed);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Deterministic EIP-3009 nonce bound to a paymentId.
    function authorizationNonce(bytes32 paymentId) public pure returns (bytes32) {
        return keccak256(abi.encode(paymentId));
    }

    function settlementOf(bytes32 paymentId) external view returns (Settlement memory) {
        return _settlements[paymentId];
    }

    function isSettled(bytes32 paymentId) external view returns (bool) {
        return _settlements[paymentId].settled;
    }

    /// @notice Direct settlement: agent pays gas, router pulls approved funds.
    function pay(
        bytes32 paymentId,
        address provider,
        bytes32 serviceId,
        address token,
        uint256 amount,
        bytes32 requestHash,
        uint256 deadline
    ) external whenNotPaused nonReentrant {
        _validate(msg.sender, provider, serviceId, token, amount, deadline, paymentId);
        _settlements[paymentId] = Settlement({
            agent: msg.sender,
            provider: provider,
            serviceId: serviceId,
            token: token,
            amount: amount,
            requestHash: requestHash,
            timestamp: block.timestamp,
            settled: true
        });
        IERC20(token).safeTransferFrom(msg.sender, provider, amount);
        policy.recordSpend(msg.sender, amount);
        emit PaymentSettled(paymentId, msg.sender, provider, serviceId, token, amount, requestHash, block.timestamp);
    }

    /// @notice Gasless settlement: relayer submits the agent's EIP-3009 auth.
    function payWithAuthorization(
        bytes32 paymentId,
        address provider,
        bytes32 serviceId,
        address token,
        uint256 amount,
        bytes32 requestHash,
        uint256 deadline,
        Authorization calldata auth
    ) external whenNotPaused nonReentrant {
        if (auth.from == address(0)) revert ZeroAddress();
        _validate(auth.from, provider, serviceId, token, amount, deadline, paymentId);
        if (auth.validBefore < block.timestamp) revert PaymentExpired();
        _settle(paymentId, auth.from, provider, serviceId, token, amount, requestHash);
        // Pulls into the router (to == msg.sender enforced by the token),
        // then forwards to the provider. The nonce binds this auth to paymentId.
        IEIP3009(token)
            .receiveWithAuthorization(
                auth.from,
                address(this),
                amount,
                auth.validAfter,
                auth.validBefore,
                authorizationNonce(paymentId),
                auth.v,
                auth.r,
                auth.s
            );
        IERC20(token).safeTransfer(provider, amount);
        policy.recordSpend(auth.from, amount);
        emit PaymentSettled(paymentId, auth.from, provider, serviceId, token, amount, requestHash, block.timestamp);
    }

    function _settle(
        bytes32 paymentId,
        address agent,
        address provider,
        bytes32 serviceId,
        address token,
        uint256 amount,
        bytes32 requestHash
    ) internal {
        _settlements[paymentId] = Settlement({
            agent: agent,
            provider: provider,
            serviceId: serviceId,
            token: token,
            amount: amount,
            requestHash: requestHash,
            timestamp: block.timestamp,
            settled: true
        });
    }

    function _validate(
        address agent,
        address provider,
        bytes32 serviceId,
        address token,
        uint256 amount,
        uint256 deadline,
        bytes32 paymentId
    ) internal view {
        if (provider == address(0) || token == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (block.timestamp > deadline) revert PaymentExpired();
        if (!allowedTokens[token]) revert TokenNotAllowed();
        if (_settlements[paymentId].settled) revert PaymentAlreadySettled();
        (bool ok, string memory reason) = policy.canSpend(agent, provider, serviceId, token, amount);
        if (!ok) revert SpendDenied(reason);
    }
}
