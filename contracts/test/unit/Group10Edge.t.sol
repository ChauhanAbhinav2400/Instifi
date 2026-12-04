// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseTest} from "../BaseTest.sol";
import {MockFeed} from "../mocks/MockFeed.sol";
import {ChainlinkOracleAdapter} from "../../src/oracle/ChainlinkOracleAdapter.sol";
import {LenderVault} from "../../src/lending/LenderVault.sol";
import {MetadataRegistry} from "../../src/registry/MetadataRegistry.sol";
import {AgentStatus, LoanStatus, OfferStatus} from "../../src/types/ProtocolTypes.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

contract Group10EdgeTest is BaseTest {
    function test_Oracle_StaleReverts() public {
        MockFeed feed = new MockFeed(8, "ETH / USD");
        feed.setRound(1, 3_000e8, block.timestamp, block.timestamp);
        ChainlinkOracleAdapter adapter = new ChainlinkOracleAdapter(address(feed), 60);
        assertEq(adapter.price(), 3_000e6);
        vm.warp(block.timestamp + 61);
        vm.expectRevert(
            abi.encodeWithSelector(ChainlinkOracleAdapter.Oracle__Stale.selector, block.timestamp - 61, 61, 60)
        );
        adapter.price();
    }

    function test_Oracle_FutureAndZeroRejected() public {
        MockFeed feed = new MockFeed(8, "ETH / USD");
        feed.setRound(1, 0, block.timestamp, block.timestamp);
        vm.expectRevert();
        new ChainlinkOracleAdapter(address(feed), 60);

        MockFeed feed2 = new MockFeed(8, "ETH / USD");
        feed2.setRound(1, 3_000e8, block.timestamp, block.timestamp + 10);
        vm.expectRevert();
        new ChainlinkOracleAdapter(address(feed2), 60);
    }

    function test_Registry_ConsentIsBoundAndSingleUse() public {
        LenderVault vault = _vault();
        uint64 agentId = _agent(vault);
        assertEq(registry.isEligible(agentId), true);
        assertEq(registry.agentIdOfWallet(runtime), agentId);

        uint64 deadline = uint64(block.timestamp + 30 minutes);
        bytes32 digest = registry.runtimeDigest(
            operator,
            runtime,
            0,
            address(vault),
            keccak256(bytes("https://agents.example/registration.json")),
            registry.consentNonce(operator),
            deadline
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(RUNTIME_KEY, MessageHashUtils.toEthSignedMessageHash(digest));
        vm.prank(operator);
        vm.expectRevert();
        registry.registerAgent(
            runtime,
            address(vault),
            "https://agents.example/registration.json",
            deadline,
            abi.encodePacked(r, s, v)
        );
    }

    function test_Registry_OnlyOperatorControlsStatus() public {
        LenderVault vault = _vault();
        uint64 agentId = _agent(vault);
        vm.prank(outsider);
        vm.expectRevert();
        registry.setStatus(agentId, AgentStatus.PAUSED);

        vm.prank(operator);
        registry.setStatus(agentId, AgentStatus.PAUSED);
        assertEq(registry.isEligible(agentId), false);

        vm.prank(operator);
        registry.setStatus(agentId, AgentStatus.ACTIVE);
        assertEq(registry.isEligible(agentId), true);

        vm.prank(operator);
        registry.retireAgent(agentId);
        assertEq(registry.isEligible(agentId), false);
    }

    function test_Metadata_OperatorOnlyAndHashes() public {
        LenderVault vault = _vault();
        uint64 agentId = _agent(vault);
        bytes32 metadataHash = keccak256("profile");
        bytes32 policyHash = keccak256("policy");

        vm.prank(outsider);
        vm.expectRevert();
        metadata.setHashes(agentId, metadataHash, policyHash);

        vm.prank(operator);
        metadata.setHashes(agentId, metadataHash, policyHash);
        assertEq(metadata.metadataHashOf(agentId), metadataHash);
        assertEq(metadata.policyHashOf(agentId), policyHash);
        assertEq(metadata.hasHashes(agentId), true);
    }

    function test_RuntimeCannotWithdrawOrChangePolicy() public {
        (uint64 loanId,) = _fullStack();
        address vault = loans.getLoan(loanId).vault;
        vm.prank(runtime);
        vm.expectRevert();
        LenderVault(vault).withdrawFreeLiquidity(1);
        vm.prank(runtime);
        vm.expectRevert();
        LenderVault(vault).setPaused(true);
    }

    function test_ThirdPartyCannotAcceptOrCancel() public {
        LenderVault vault = _vault();
        _agent(vault);
        uint64 requestId = _request();
        uint64 offerId = _offer(requestId, 1200);
        vm.prank(outsider);
        vm.expectRevert();
        market.acceptOffer(offerId);
        vm.prank(outsider);
        vm.expectRevert();
        market.cancelOffer(offerId);
        vm.prank(borrower);
        market.rejectOffer(offerId);
        assertEq(uint8(market.getOffer(offerId).status), uint8(OfferStatus.REJECTED));
    }
}
