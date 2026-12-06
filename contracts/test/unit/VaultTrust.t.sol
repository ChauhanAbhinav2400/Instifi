// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {BaseTest} from "../BaseTest.sol";
import {LenderVault} from "../../src/lending/LenderVault.sol";
import {LenderAgentRegistry} from "../../src/registry/LenderAgentRegistry.sol";
import {CreditMarketplace} from "../../src/market/CreditMarketplace.sol";
import {ILenderVault} from "../../src/interfaces/ILenderVault.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// A borrower must never lock collateral against a vault that does not pay.
contract VaultTrustTest is BaseTest {
    function _register(address vault) internal {
        uint64 deadline = uint64(block.timestamp + 30 minutes);
        bytes32 digest = registry.runtimeDigest(
            operator,
            runtime,
            0,
            vault,
            keccak256(bytes("https://agents.example/registration.json")),
            registry.consentNonce(operator),
            deadline
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(RUNTIME_KEY, MessageHashUtils.toEthSignedMessageHash(digest));
        vm.prank(operator);
        registry.registerAgent(runtime, vault, "https://agents.example/registration.json", deadline, abi.encodePacked(r, s, v));
    }

    function test_Registry_RejectsVaultNotFromFactory() public {
        // Same bytecode, same getters, but not created by the factory.
        vm.prank(operator);
        LenderVault lookalike = new LenderVault(address(iUSDC), operator, address(market), address(loans));
        vm.expectRevert(abi.encodeWithSelector(LenderAgentRegistry.Registry__InvalidVault.selector, address(lookalike)));
        this.registerExternal(address(lookalike));
    }

    function registerExternal(address vault) external {
        _register(vault);
    }

    function test_Registry_RequiresInstalledFactory() public {
        LenderAgentRegistry fresh = new LenderAgentRegistry(address(iUSDC));
        LenderVault vault = _vault();
        vm.prank(operator);
        vm.expectRevert(LenderAgentRegistry.Registry__VaultFactoryNotInstalled.selector);
        fresh.registerAgent(runtime, address(vault), "https://agents.example/registration.json", uint64(block.timestamp + 60), "");
    }

    function test_Registry_FactoryInstallIsDeployerOnlyAndOnce() public {
        LenderAgentRegistry fresh = new LenderAgentRegistry(address(iUSDC));
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(LenderAgentRegistry.Registry__NotDeployer.selector, operator));
        fresh.installVaultFactory(address(factory));

        fresh.installVaultFactory(address(factory));
        assertEq(fresh.vaultFactory(), address(factory));
        vm.expectRevert(abi.encodeWithSelector(LenderAgentRegistry.Registry__VaultFactoryAlreadyInstalled.selector, address(factory)));
        fresh.installVaultFactory(address(factory));

        // Already installed on the shared registry in setUp.
        vm.expectRevert(abi.encodeWithSelector(LenderAgentRegistry.Registry__VaultFactoryAlreadyInstalled.selector, address(factory)));
        registry.installVaultFactory(address(factory));
    }

    function test_Accept_RevertsWhenDisburseDoesNotPay() public {
        LenderVault vault = _vault();
        _agent(vault);
        uint64 requestId = _request();
        uint64 offerId = _offer(requestId, 1500);
        // The vault "succeeds" without transferring anything.
        vm.mockCall(address(vault), abi.encodeWithSelector(ILenderVault.disburse.selector), "");
        uint256 collateralBefore = tWETH.balanceOf(borrower);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(CreditMarketplace.Marketplace__DisbursementShort.selector, uint256(450e6), uint256(0)));
        market.acceptOffer(offerId);
        assertEq(tWETH.balanceOf(borrower), collateralBefore, "collateral stays with the borrower");
    }
}
