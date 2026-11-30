// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {AgentSpendingPolicy} from "../src/AgentSpendingPolicy.sol";
import {AgentPaymentRouter} from "../src/AgentPaymentRouter.sol";
import {MockUSD8} from "../src/MockUSD8.sol";

/// @notice Deploy AgentMeter to a LOCAL anvil chain (31337) for the demo.
///         Env (all required — scripts/demo.sh parses them from anvil's log):
///           AGENT       main demo agent address (anvil account 0)
///           PROVIDER    provider/payee address (anvil account 1)
///           TIGHT_AGENT tight-policy agent address (fixed demo test key)
///           DEPLOYER_PRIVATE_KEY  broadcast key (anvil account 0 key)
///         Usage:
///           forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 \
///             --broadcast --legacy --private-key $DEPLOYER_PRIVATE_KEY
///         Prints labeled lines that scripts/demo.sh parses:
///           MockUSD8: 0x... / AgentSpendingPolicy: 0x... /
///           AgentPaymentRouter: 0x... / Provider: 0x... /
///           Agent: 0x... / TightAgent: 0x...
contract DeployLocal is Script {
    function run() external {
        address agent = vm.envAddress("AGENT");
        address provider = vm.envAddress("PROVIDER");
        address tightAgent = vm.envAddress("TIGHT_AGENT");

        vm.startBroadcast();
        MockUSD8 token = new MockUSD8();
        AgentSpendingPolicy policy = new AgentSpendingPolicy();
        AgentPaymentRouter router = new AgentPaymentRouter(address(policy), address(token));
        policy.setRouter(address(router));

        // 10 tUSD8 (10_000_000 base units) to each demo agent.
        token.mint(agent, 10_000_000);
        token.mint(tightAgent, 10_000_000);

        bytes32[] memory services = new bytes32[](3);
        services[0] = keccak256("market-snapshot");
        services[1] = keccak256("research");
        services[2] = keccak256("compute");
        address[] memory providers = new address[](1);
        providers[0] = provider;

        // Main agent: maxPerTx 0.05, maxPerDay 0.50, 30-day expiry.
        policy.createPolicy(
            agent, 50_000, 500_000, address(token), uint64(block.timestamp + 30 days), providers, services
        );
        // Tight agent: maxPerTx 0.03 — research (0.05) must be refused.
        policy.createPolicy(
            tightAgent, 30_000, 500_000, address(token), uint64(block.timestamp + 30 days), providers, services
        );
        vm.stopBroadcast();

        console.log("MockUSD8: %s", address(token));
        console.log("AgentSpendingPolicy: %s", address(policy));
        console.log("AgentPaymentRouter: %s", address(router));
        console.log("Provider: %s", provider);
        console.log("Agent: %s", agent);
        console.log("TightAgent: %s", tightAgent);
    }
}
