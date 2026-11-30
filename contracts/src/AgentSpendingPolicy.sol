// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title AgentSpendingPolicy
/// @notice On-chain spending policy for an autonomous agent.
/// @dev One active policy per agent. Daily spend is keyed by UTC day
///      (block.timestamp / 86400) so accounting is deterministic.
///      Only the AgentPaymentRouter may call recordSpend; the router is the
///      only path through which policy-checked payments settle, so a policy
///      genuinely gates settlement (it does not pretend to control an EOA's
///      arbitrary ERC-20 transfers).
contract AgentSpendingPolicy is Ownable {
    struct Policy {
        address agent;
        address owner;
        uint256 maxPerTx;
        uint256 maxPerDay;
        address token;
        uint64 expiresAt;
        bool active;
    }

    error ZeroAddress();
    error ZeroAmount();
    error ExpiredPolicy();
    error PolicyExists();
    error NoPolicy();
    error NotPolicyOwner();
    error OnlyRouter();
    error InvalidLimit();
    error SpendDenied(string reason);

    event PolicyCreated(
        address indexed agent,
        address indexed owner,
        uint256 maxPerTx,
        uint256 maxPerDay,
        address token,
        uint64 expiresAt
    );
    event PolicyUpdated(address indexed agent, uint256 maxPerTx, uint256 maxPerDay, uint64 expiresAt);
    event PolicyRevoked(address indexed agent);
    event ProviderAuthorized(address indexed agent, address indexed provider);
    event ProviderRemoved(address indexed agent, address indexed provider);
    event ServiceAuthorized(address indexed agent, bytes32 indexed serviceId);
    event ServiceRemoved(address indexed agent, bytes32 indexed serviceId);
    event SpendRecorded(address indexed agent, uint256 amount, uint256 day, uint256 dayTotal);
    event RouterSet(address indexed router);

    mapping(address => Policy) private _policies;
    mapping(address => mapping(address => bool)) private _allowedProviders;
    mapping(address => mapping(bytes32 => bool)) private _allowedServices;
    mapping(address => mapping(uint256 => uint256)) private _dailySpent;

    address public router;

    constructor() Ownable(msg.sender) {}

    modifier onlyPolicyOwner(address agent) {
        if (_policies[agent].owner != msg.sender) revert NotPolicyOwner();
        _;
    }

    function setRouter(address router_) external onlyOwner {
        if (router_ == address(0)) revert ZeroAddress();
        router = router_;
        emit RouterSet(router_);
    }

    function createPolicy(
        address agent,
        uint256 maxPerTx,
        uint256 maxPerDay,
        address token,
        uint64 expiresAt,
        address[] calldata providers,
        bytes32[] calldata serviceIds
    ) external {
        if (agent == address(0) || token == address(0)) revert ZeroAddress();
        if (maxPerTx == 0 || maxPerDay < maxPerTx) revert InvalidLimit();
        if (expiresAt <= block.timestamp) revert ExpiredPolicy();
        if (_policies[agent].active) revert PolicyExists();

        _policies[agent] = Policy({
            agent: agent,
            owner: msg.sender,
            maxPerTx: maxPerTx,
            maxPerDay: maxPerDay,
            token: token,
            expiresAt: expiresAt,
            active: true
        });
        for (uint256 i = 0; i < providers.length; i++) {
            if (providers[i] == address(0)) revert ZeroAddress();
            _allowedProviders[agent][providers[i]] = true;
            emit ProviderAuthorized(agent, providers[i]);
        }
        for (uint256 i = 0; i < serviceIds.length; i++) {
            _allowedServices[agent][serviceIds[i]] = true;
            emit ServiceAuthorized(agent, serviceIds[i]);
        }
        emit PolicyCreated(agent, msg.sender, maxPerTx, maxPerDay, token, expiresAt);
    }

    function updatePolicy(address agent, uint256 maxPerTx, uint256 maxPerDay, uint64 expiresAt)
        external
        onlyPolicyOwner(agent)
    {
        Policy storage p = _policies[agent];
        if (!p.active) revert NoPolicy();
        if (maxPerTx == 0 || maxPerDay < maxPerTx) revert InvalidLimit();
        if (expiresAt <= block.timestamp) revert ExpiredPolicy();
        p.maxPerTx = maxPerTx;
        p.maxPerDay = maxPerDay;
        p.expiresAt = expiresAt;
        emit PolicyUpdated(agent, maxPerTx, maxPerDay, expiresAt);
    }

    function revokePolicy(address agent) external onlyPolicyOwner(agent) {
        if (!_policies[agent].active) revert NoPolicy();
        _policies[agent].active = false;
        emit PolicyRevoked(agent);
    }

    function authorizeProvider(address agent, address provider) external onlyPolicyOwner(agent) {
        if (provider == address(0)) revert ZeroAddress();
        _allowedProviders[agent][provider] = true;
        emit ProviderAuthorized(agent, provider);
    }

    function removeProvider(address agent, address provider) external onlyPolicyOwner(agent) {
        _allowedProviders[agent][provider] = false;
        emit ProviderRemoved(agent, provider);
    }

    function authorizeService(address agent, bytes32 serviceId) external onlyPolicyOwner(agent) {
        _allowedServices[agent][serviceId] = true;
        emit ServiceAuthorized(agent, serviceId);
    }

    function removeService(address agent, bytes32 serviceId) external onlyPolicyOwner(agent) {
        _allowedServices[agent][serviceId] = false;
        emit ServiceRemoved(agent, serviceId);
    }

    /// @notice Returns (allowed, reason). reason is "" when allowed.
    function canSpend(address agent, address provider, bytes32 serviceId, address token, uint256 amount)
        public
        view
        returns (bool allowed, string memory reason)
    {
        Policy memory p = _policies[agent];
        if (!p.active) return (false, "no active policy");
        if (block.timestamp > p.expiresAt) return (false, "policy expired");
        if (p.token != token) return (false, "token not allowed");
        if (!_allowedProviders[agent][provider]) return (false, "provider not allowed");
        if (!_allowedServices[agent][serviceId]) return (false, "service not allowed");
        if (amount == 0 || amount > p.maxPerTx) return (false, "exceeds per-transaction limit");
        if (_dailySpent[agent][_day()] + amount > p.maxPerDay) return (false, "exceeds daily limit");
        return (true, "");
    }

    /// @notice Called by the router after a successful transfer. Re-checks
    ///         caps defensively so the policy is the final authority.
    function recordSpend(address agent, uint256 amount) external {
        if (msg.sender != router) revert OnlyRouter();
        Policy memory p = _policies[agent];
        if (!p.active) revert SpendDenied("no active policy");
        if (block.timestamp > p.expiresAt) revert SpendDenied("policy expired");
        if (amount == 0 || amount > p.maxPerTx) revert SpendDenied("exceeds per-transaction limit");
        uint256 day = _day();
        uint256 total = _dailySpent[agent][day] + amount;
        if (total > p.maxPerDay) revert SpendDenied("exceeds daily limit");
        _dailySpent[agent][day] = total;
        emit SpendRecorded(agent, amount, day, total);
    }

    function getPolicy(address agent) external view returns (Policy memory) {
        return _policies[agent];
    }

    function isProviderAllowed(address agent, address provider) external view returns (bool) {
        return _allowedProviders[agent][provider];
    }

    function isServiceAllowed(address agent, bytes32 serviceId) external view returns (bool) {
        return _allowedServices[agent][serviceId];
    }

    function dailySpent(address agent, uint256 day) external view returns (uint256) {
        return _dailySpent[agent][day];
    }

    function usage(address agent) external view returns (uint256 day, uint256 spentToday, uint256 maxPerDay) {
        day = _day();
        spentToday = _dailySpent[agent][day];
        maxPerDay = _policies[agent].maxPerDay;
    }

    function _day() internal view returns (uint256) {
        return block.timestamp / 86400;
    }
}
