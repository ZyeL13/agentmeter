// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {AgentSpendingPolicy} from "../src/AgentSpendingPolicy.sol";
import {AgentPaymentRouter} from "../src/AgentPaymentRouter.sol";
import {MockUSD8} from "../src/MockUSD8.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice Token whose transferFrom re-enters the router (reentrancy probe).
contract ReentrantToken is IERC20 {
    AgentPaymentRouter public router;
    bytes32 public pid;
    address public provider;
    bytes32 public serviceId;

    constructor() {}

    function arm(AgentPaymentRouter r, bytes32 p, address prov, bytes32 s) external {
        router = r;
        pid = p;
        provider = prov;
        serviceId = s;
    }

    function totalSupply() external pure returns (uint256) {
        return 0;
    }

    function balanceOf(address) external pure returns (uint256) {
        return 1_000_000_000;
    }

    function allowance(address, address) external pure returns (uint256) {
        return 1_000_000_000;
    }

    function transfer(address, uint256) external pure returns (bool) {
        return true;
    }

    function approve(address, uint256) external pure returns (bool) {
        return true;
    }

    function transferFrom(address, address, uint256) external returns (bool) {
        // Re-enter the router mid-settlement with a fresh paymentId.
        router.pay(pid, provider, serviceId, address(this), 1_000, bytes32(0), block.timestamp + 1 hours);
        return true;
    }
}

contract AgentMeterTest is Test {
    AgentSpendingPolicy public policy;
    AgentPaymentRouter public router;
    MockUSD8 public token;
    MockUSD8 public otherToken;

    uint256 constant AGENT_PK = 0x1234;
    address public agent;
    address public provider = makeAddr("provider");
    address public stranger = makeAddr("stranger");

    bytes32 public constant SNAPSHOT = keccak256("market-snapshot");
    bytes32 public constant RESEARCH = keccak256("research");
    bytes32 public constant COMPUTE = keccak256("compute");

    uint256 constant MAX_PER_TX = 50_000; // 0.05 tUSD8
    uint256 constant MAX_PER_DAY = 100_000; // 0.10 tUSD8

    function setUp() public {
        agent = vm.addr(AGENT_PK);
        policy = new AgentSpendingPolicy();
        token = new MockUSD8();
        otherToken = new MockUSD8();
        router = new AgentPaymentRouter(address(policy), address(token));
        policy.setRouter(address(router));

        address[] memory providers = new address[](1);
        providers[0] = provider;
        bytes32[] memory services = new bytes32[](3);
        services[0] = SNAPSHOT;
        services[1] = RESEARCH;
        services[2] = COMPUTE;
        policy.createPolicy(
            agent, MAX_PER_TX, MAX_PER_DAY, address(token), uint64(block.timestamp + 30 days), providers, services
        );

        token.mint(agent, 1_000_000);
        vm.prank(agent);
        token.approve(address(router), type(uint256).max);
    }

    // ---------- policy ----------

    function testCreatePolicyStoresFields() public view {
        AgentSpendingPolicy.Policy memory p = policy.getPolicy(agent);
        assertEq(p.agent, agent);
        assertEq(p.maxPerTx, MAX_PER_TX);
        assertEq(p.maxPerDay, MAX_PER_DAY);
        assertEq(p.token, address(token));
        assertTrue(p.active);
        assertTrue(policy.isProviderAllowed(agent, provider));
        assertTrue(policy.isServiceAllowed(agent, RESEARCH));
    }

    function testCreateDuplicatePolicyReverts() public {
        address[] memory providers = new address[](0);
        bytes32[] memory services = new bytes32[](0);
        vm.expectRevert(AgentSpendingPolicy.PolicyExists.selector);
        policy.createPolicy(agent, 1, 1, address(token), uint64(block.timestamp + 1 days), providers, services);
    }

    function testUpdatePolicy() public {
        policy.updatePolicy(agent, 60_000, 200_000, uint64(block.timestamp + 60 days));
        AgentSpendingPolicy.Policy memory p = policy.getPolicy(agent);
        assertEq(p.maxPerTx, 60_000);
        assertEq(p.maxPerDay, 200_000);
    }

    function testUpdatePolicyOnlyOwner() public {
        vm.prank(stranger);
        vm.expectRevert(AgentSpendingPolicy.NotPolicyOwner.selector);
        policy.updatePolicy(agent, 1, 1, uint64(block.timestamp + 1 days));
    }

    function testRevokePolicyBlocksSpend() public {
        policy.revokePolicy(agent);
        (bool ok, string memory reason) = policy.canSpend(agent, provider, SNAPSHOT, address(token), 10_000);
        assertFalse(ok);
        assertEq(reason, "no active policy");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "no active policy"));
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours
        );
    }

    function testAuthorizeAndRemoveProvider() public {
        address p2 = makeAddr("provider2");
        policy.authorizeProvider(agent, p2);
        assertTrue(policy.isProviderAllowed(agent, p2));
        policy.removeProvider(agent, p2);
        assertFalse(policy.isProviderAllowed(agent, p2));
        (bool ok,) = policy.canSpend(agent, p2, SNAPSHOT, address(token), 10_000);
        assertFalse(ok);
    }

    function testAuthorizeAndRemoveService() public {
        bytes32 s2 = keccak256("new-service");
        policy.authorizeService(agent, s2);
        assertTrue(policy.isServiceAllowed(agent, s2));
        policy.removeService(agent, s2);
        assertFalse(policy.isServiceAllowed(agent, s2));
    }

    function testExpiredPolicy() public {
        vm.warp(block.timestamp + 31 days);
        (bool ok, string memory reason) = policy.canSpend(agent, provider, SNAPSHOT, address(token), 10_000);
        assertFalse(ok);
        assertEq(reason, "policy expired");
    }

    function testRecordSpendOnlyRouter() public {
        vm.prank(agent);
        vm.expectRevert(AgentSpendingPolicy.OnlyRouter.selector);
        policy.recordSpend(agent, 1_000);
    }

    // ---------- router: direct pay ----------

    function testPaySettlesAndRecordsSpend() public {
        uint256 agentBefore = token.balanceOf(agent);
        uint256 providerBefore = token.balanceOf(provider);
        bytes32 pid = bytes32(uint256(42));
        vm.prank(agent);
        router.pay(pid, provider, SNAPSHOT, address(token), 10_000, keccak256("req-1"), block.timestamp + 1 hours);
        assertEq(token.balanceOf(agent), agentBefore - 10_000);
        assertEq(token.balanceOf(provider), providerBefore + 10_000);
        assertTrue(router.isSettled(pid));
        AgentPaymentRouter.Settlement memory s = router.settlementOf(pid);
        assertEq(s.agent, agent);
        assertEq(s.amount, 10_000);
        assertEq(s.serviceId, SNAPSHOT);
        (uint256 day, uint256 spent,) = policy.usage(agent);
        assertEq(spent, 10_000);
        assertEq(day, block.timestamp / 86400);
    }

    function testPayUnauthorizedProviderReverts() public {
        address bad = makeAddr("bad-provider");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "provider not allowed"));
        router.pay(bytes32(uint256(1)), bad, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours);
    }

    function testPayUnauthorizedServiceReverts() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "service not allowed"));
        router.pay(
            bytes32(uint256(1)),
            provider,
            keccak256("evil-service"),
            address(token),
            10_000,
            bytes32(0),
            block.timestamp + 1 hours
        );
    }

    function testPayExceedsPerTxLimitReverts() public {
        vm.prank(agent);
        vm.expectRevert(
            abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "exceeds per-transaction limit")
        );
        router.pay(
            bytes32(uint256(1)), provider, RESEARCH, address(token), 50_001, bytes32(0), block.timestamp + 1 hours
        );
    }

    function testPayExceedsDailyLimitReverts() public {
        vm.startPrank(agent);
        router.pay(
            bytes32(uint256(1)), provider, RESEARCH, address(token), 50_000, bytes32(0), block.timestamp + 1 hours
        );
        router.pay(
            bytes32(uint256(2)), provider, RESEARCH, address(token), 50_000, bytes32(0), block.timestamp + 1 hours
        );
        vm.expectRevert(abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "exceeds daily limit"));
        router.pay(
            bytes32(uint256(3)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours
        );
        vm.stopPrank();
    }

    function testDailyCapResetsNextDay() public {
        vm.startPrank(agent);
        router.pay(
            bytes32(uint256(1)), provider, RESEARCH, address(token), 50_000, bytes32(0), block.timestamp + 1 hours
        );
        router.pay(
            bytes32(uint256(2)), provider, RESEARCH, address(token), 50_000, bytes32(0), block.timestamp + 1 hours
        );
        vm.stopPrank();
        vm.warp(block.timestamp + 86401);
        vm.prank(agent);
        router.pay(
            bytes32(uint256(3)), provider, RESEARCH, address(token), 50_000, bytes32(0), block.timestamp + 1 hours
        );
        (, uint256 spent,) = policy.usage(agent);
        assertEq(spent, 50_000);
    }

    function testDuplicatePaymentIdReverts() public {
        bytes32 pid = bytes32(uint256(7));
        vm.startPrank(agent);
        router.pay(pid, provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours);
        vm.expectRevert(AgentPaymentRouter.PaymentAlreadySettled.selector);
        router.pay(pid, provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours);
        vm.stopPrank();
    }

    function testPayExpiredDeadlineReverts() public {
        vm.prank(agent);
        vm.expectRevert(AgentPaymentRouter.PaymentExpired.selector);
        router.pay(bytes32(uint256(1)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp - 1);
    }

    function testPayWrongTokenNotAllowlistedReverts() public {
        otherToken.mint(agent, 1_000_000);
        vm.prank(agent);
        otherToken.approve(address(router), type(uint256).max);
        vm.prank(agent);
        vm.expectRevert(AgentPaymentRouter.TokenNotAllowed.selector);
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(otherToken), 10_000, bytes32(0), block.timestamp + 1 hours
        );
    }

    function testPayPolicyTokenMismatchReverts() public {
        // Allowlist the other token at the router, but the policy only allows `token`.
        router.setTokenAllowed(address(otherToken), true);
        otherToken.mint(agent, 1_000_000);
        vm.prank(agent);
        otherToken.approve(address(router), type(uint256).max);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "token not allowed"));
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(otherToken), 10_000, bytes32(0), block.timestamp + 1 hours
        );
    }

    function testPayInsufficientFundsReverts() public {
        address poor = vm.addr(0x9999);
        token.mint(poor, 100);
        vm.prank(poor);
        token.approve(address(router), type(uint256).max);
        // poor has no policy at all -> SpendDenied first; give poor a policy then check funds.
        address[] memory providers = new address[](1);
        providers[0] = provider;
        bytes32[] memory services = new bytes32[](1);
        services[0] = SNAPSHOT;
        policy.createPolicy(
            poor, 50_000, 100_000, address(token), uint64(block.timestamp + 1 days), providers, services
        );
        vm.prank(poor);
        vm.expectRevert();
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours
        );
    }

    function testPayWhenPausedReverts() public {
        router.pause();
        vm.prank(agent);
        vm.expectRevert();
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours
        );
        router.unpause();
        vm.prank(agent);
        router.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(token), 10_000, bytes32(0), block.timestamp + 1 hours
        );
        assertTrue(router.isSettled(bytes32(uint256(1))));
    }

    function testOnlyOwnerCanPauseAndAllowToken() public {
        vm.prank(stranger);
        vm.expectRevert();
        router.pause();
        vm.prank(stranger);
        vm.expectRevert();
        router.setTokenAllowed(address(otherToken), true);
    }

    function testReentrancyAttemptReverts() public {
        ReentrantToken evil = new ReentrantToken();
        AgentSpendingPolicy policy2 = new AgentSpendingPolicy();
        AgentPaymentRouter router2 = new AgentPaymentRouter(address(policy2), address(evil));
        policy2.setRouter(address(router2));
        address[] memory providers = new address[](1);
        providers[0] = provider;
        bytes32[] memory services = new bytes32[](1);
        services[0] = SNAPSHOT;
        policy2.createPolicy(
            agent, 50_000, 100_000, address(evil), uint64(block.timestamp + 1 days), providers, services
        );
        evil.arm(router2, bytes32(uint256(99)), provider, SNAPSHOT);
        vm.prank(agent);
        vm.expectRevert();
        router2.pay(
            bytes32(uint256(1)), provider, SNAPSHOT, address(evil), 1_000, bytes32(0), block.timestamp + 1 hours
        );
        assertFalse(router2.isSettled(bytes32(uint256(1))));
    }

    // ---------- router: EIP-3009 payWithAuthorization ----------

    function _signReceiveAuth(bytes32 pid, uint256 value, uint256 validAfter, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 nonce = router.authorizationNonce(pid);
        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                agent,
                address(router),
                value,
                validAfter,
                validBefore,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (v, r, s) = vm.sign(AGENT_PK, digest);
    }

    function _signedAuth(bytes32 pid, uint256 amount, uint256 validAfter, uint256 validBefore)
        internal
        view
        returns (AgentPaymentRouter.Authorization memory auth)
    {
        (uint8 v, bytes32 r, bytes32 s) = _signReceiveAuth(pid, amount, validAfter, validBefore);
        auth = AgentPaymentRouter.Authorization(agent, validAfter, validBefore, v, r, s);
    }

    function _submitAuth(bytes32 pid, bytes32 service, uint256 amount, AgentPaymentRouter.Authorization memory auth)
        internal
    {
        router.payWithAuthorization(
            pid, provider, service, address(token), amount, bytes32(0), block.timestamp + 1 hours, auth
        );
    }

    function testPayWithAuthorizationSettles() public {
        bytes32 pid = bytes32(uint256(100));
        uint256 providerBefore = token.balanceOf(provider);
        // Anyone (here: a stranger relayer) may submit.
        AgentPaymentRouter.Authorization memory auth = _signedAuth(pid, 20_000, 0, block.timestamp + 1 hours);
        vm.prank(stranger);
        _submitAuth(pid, COMPUTE, 20_000, auth);
        assertEq(token.balanceOf(provider), providerBefore + 20_000);
        assertTrue(router.isSettled(pid));
        assertTrue(token.authorizationState(agent, router.authorizationNonce(pid)));
        (, uint256 spent,) = policy.usage(agent);
        assertEq(spent, 20_000);
    }

    function testPayWithAuthorizationReplayReverts() public {
        bytes32 pid = bytes32(uint256(101));
        AgentPaymentRouter.Authorization memory auth = _signedAuth(pid, 20_000, 0, block.timestamp + 1 hours);
        vm.prank(stranger);
        _submitAuth(pid, COMPUTE, 20_000, auth);
        vm.prank(stranger);
        vm.expectRevert(AgentPaymentRouter.PaymentAlreadySettled.selector);
        _submitAuth(pid, COMPUTE, 20_000, auth);
    }

    function testPayWithAuthorizationWrongNonceReverts() public {
        bytes32 pid = bytes32(uint256(102));
        bytes32 otherPid = bytes32(uint256(103));
        bytes32 nonce = router.authorizationNonce(otherPid);
        bytes32 structHash = keccak256(
            abi.encode(
                token.RECEIVE_WITH_AUTHORIZATION_TYPEHASH(),
                agent,
                address(router),
                20_000,
                0,
                block.timestamp + 1 hours,
                nonce
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(AGENT_PK, digest);
        vm.prank(stranger);
        vm.expectRevert();
        router.payWithAuthorization(
            pid,
            provider,
            COMPUTE,
            address(token),
            20_000,
            bytes32(0),
            block.timestamp + 1 hours,
            AgentPaymentRouter.Authorization(agent, 0, block.timestamp + 1 hours, v, r, s)
        );
        assertFalse(router.isSettled(pid));
    }

    function testPayWithAuthorizationExpiredAuthReverts() public {
        bytes32 pid = bytes32(uint256(104));
        uint256 validBefore = block.timestamp + 1 hours;
        AgentPaymentRouter.Authorization memory auth = _signedAuth(pid, 20_000, 0, validBefore);
        vm.warp(block.timestamp + 2 hours);
        vm.prank(stranger);
        vm.expectRevert();
        _submitAuth(pid, COMPUTE, 20_000, auth);
    }

    function testPayWithAuthorizationOverLimitReverts() public {
        bytes32 pid = bytes32(uint256(105));
        uint256 validBefore = block.timestamp + 1 hours;
        // Sign for 60_000 (> maxPerTx 50_000): token auth is valid, policy must block.
        AgentPaymentRouter.Authorization memory auth = _signedAuth(pid, 60_000, 0, validBefore);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(AgentPaymentRouter.SpendDenied.selector, "exceeds per-transaction limit")
        );
        _submitAuth(pid, RESEARCH, 60_000, auth);
    }

    function testAuthorizationNonceIsPaymentBound() public view {
        assertEq(router.authorizationNonce(bytes32(uint256(1))), keccak256(abi.encode(bytes32(uint256(1)))));
        assertTrue(router.authorizationNonce(bytes32(uint256(1))) != router.authorizationNonce(bytes32(uint256(2))));
    }
}
