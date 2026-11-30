// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {AgentSpendingPolicy} from "../src/AgentSpendingPolicy.sol";
import {AgentPaymentRouter} from "../src/AgentPaymentRouter.sol";

/// @notice Deploy AgentMeter to QDay Aevum testnet (chain 44005).
///         Usage (legacy txs on Aevum):
///           forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info \
///             --broadcast --legacy --private-key $DEPLOYER_PRIVATE_KEY
///         Env: TUSD8 (default 0x456569838f1d43009A91ebA4263147Afd7233483)
contract Deploy is Script {
    function run() external {
        address tusd8 = vm.envOr("TUSD8", address(0x456569838f1d43009A91ebA4263147Afd7233483));
        vm.startBroadcast();
        AgentSpendingPolicy policy = new AgentSpendingPolicy();
        AgentPaymentRouter router = new AgentPaymentRouter(address(policy), tusd8);
        policy.setRouter(address(router));
        vm.stopBroadcast();
        console.log("AgentSpendingPolicy:", address(policy));
        console.log("AgentPaymentRouter:", address(router));
        console.log("tUSD8:", tusd8);
        console.log("deployer:", msg.sender);
    }
}
