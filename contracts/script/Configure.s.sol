// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {AgentSpendingPolicy} from "../src/AgentSpendingPolicy.sol";

/// @notice Create a demo spending policy on already-deployed contracts.
///         Env: POLICY_CONTRACT, AGENT, PROVIDER, TUSD8,
///              MAX_PER_TX (base units, default 50000 = 0.05 tUSD8),
///              MAX_PER_DAY (default 500000 = 0.50 tUSD8),
///              EXPIRES_IN_SECONDS (default 30 days).
///         Service ids are keccak256("market-snapshot"), ("research"), ("compute").
contract Configure is Script {
    function run() external {
        address policyAddr = vm.envAddress("POLICY_CONTRACT");
        address agent = vm.envAddress("AGENT");
        address provider = vm.envAddress("PROVIDER");
        address tusd8 = vm.envOr("TUSD8", address(0x456569838f1d43009A91ebA4263147Afd7233483));
        uint256 maxPerTx = vm.envOr("MAX_PER_TX", uint256(50_000));
        uint256 maxPerDay = vm.envOr("MAX_PER_DAY", uint256(500_000));
        uint256 expiresIn = vm.envOr("EXPIRES_IN_SECONDS", uint256(30 days));

        address[] memory providers = new address[](1);
        providers[0] = provider;
        bytes32[] memory services = new bytes32[](3);
        services[0] = keccak256("market-snapshot");
        services[1] = keccak256("research");
        services[2] = keccak256("compute");

        vm.startBroadcast();
        AgentSpendingPolicy(policyAddr)
            .createPolicy(agent, maxPerTx, maxPerDay, tusd8, uint64(block.timestamp + expiresIn), providers, services);
        vm.stopBroadcast();
        console.log("policy created for agent:", agent);
        console.log("provider:", provider);
        console.log("maxPerTx (base units):", maxPerTx);
        console.log("maxPerDay (base units):", maxPerDay);
    }
}
