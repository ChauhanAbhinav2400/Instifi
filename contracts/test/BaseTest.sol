// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {MockToken} from "./mocks/MockToken.sol";
import {FixedPriceOracle} from "./mocks/FixedPriceOracle.sol";
import {CreditMarketplace} from "../src/market/CreditMarketplace.sol";
import {InstallmentLoan} from "../src/lending/InstallmentLoan.sol";
import {CollateralEscrow} from "../src/lending/CollateralEscrow.sol";
import {LiquidationPool} from "../src/lending/LiquidationPool.sol";
import {LenderVault} from "../src/lending/LenderVault.sol";
import {LenderVaultFactory} from "../src/lending/LenderVaultFactory.sol";
import {LenderAgentRegistry} from "../src/registry/LenderAgentRegistry.sol";
import {MetadataRegistry} from "../src/registry/MetadataRegistry.sol";
import {AgentStatus} from "../src/types/ProtocolTypes.sol";

abstract contract BaseTest is Test {
    MockToken internal iUSDC;
    MockToken internal tWETH;
    FixedPriceOracle internal oracle;
    InstallmentLoan internal loans;
    CreditMarketplace internal market;
    LenderAgentRegistry internal registry;
    MetadataRegistry internal metadata;
    LenderVaultFactory internal factory;

    address internal governor = makeAddr("governor");
    address internal operator = makeAddr("operator");
    address internal runtime = makeAddr("runtime");
    address internal borrower = makeAddr("borrower");
    address internal outsider = makeAddr("outsider");
    address internal keeper = makeAddr("keeper");

    uint256 internal constant RUNTIME_KEY = 0xA11CE;
    uint256 internal constant PRICE_6 = 3_000e6;
    LiquidationPool internal pool;
    CollateralEscrow internal escrow;
    uint64 internal constant INTERVAL = 300;
    uint64 internal constant GRACE = 3600;

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        runtime = vm.addr(RUNTIME_KEY);

        iUSDC = new MockToken("iUSDC", 6);
        tWETH = new MockToken("tWETH", 18);
        oracle = new FixedPriceOracle(PRICE_6, 3600);

        loans = new InstallmentLoan(
            address(iUSDC), address(tWETH), address(oracle), governor, INTERVAL, GRACE
        );
        registry = new LenderAgentRegistry(address(iUSDC));
        market = new CreditMarketplace(
            address(iUSDC),
            address(tWETH),
            address(oracle),
            address(registry),
            address(loans),
            8000
        );
        vm.prank(governor);
        loans.installMarketplace(address(market));

        pool = LiquidationPool(address(loans.pool()));
        escrow = CollateralEscrow(address(loans.escrow()));
        factory = new LenderVaultFactory(address(iUSDC), address(market), address(loans));
        registry.installVaultFactory(address(factory));
        metadata = new MetadataRegistry(address(registry));

        iUSDC.mint(operator, 1_000_000e6);
        iUSDC.mint(borrower, 100_000e6);
        tWETH.mint(borrower, 100e18);
        iUSDC.mint(governor, 1_000_000e6);

        vm.prank(operator);
        iUSDC.approve(address(pool), type(uint256).max);
        vm.prank(borrower);
        iUSDC.approve(address(loans), type(uint256).max);
        vm.prank(borrower);
        tWETH.approve(address(escrow), type(uint256).max);
    }

    function _vault() internal returns (LenderVault vault) {
        vm.prank(operator);
        vault = LenderVault(factory.createVault());
        vm.prank(operator);
        iUSDC.approve(address(vault), type(uint256).max);
        vm.prank(operator);
        vault.deposit(500_000e6);
    }

    function _agent(LenderVault vault) internal returns (uint64 agentId) {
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
        bytes memory consent = abi.encodePacked(r, s, v);
        vm.prank(operator);
        agentId = registry.registerAgent(
            runtime,
            address(vault),
            "https://agents.example/registration.json",
            deadline,
            consent
        );
    }

    function _fundPool(uint256 amount) internal {
        vm.prank(governor);
        iUSDC.approve(address(pool), type(uint256).max);
        vm.prank(governor);
        pool.fund(amount);
    }

    function _request() internal returns (uint64 requestId) {
        vm.prank(borrower);
        requestId = market.createRequest(
            450e6,
            6,
            2200,
            85e6,
            1e18,
            uint64(block.timestamp + 1 days)
        );
    }

    function _offer(uint64 requestId, uint16 aprBps) internal returns (uint64 offerId) {
        vm.prank(runtime);
        offerId = market.submitOffer(requestId, aprBps, 1e18, uint64(block.timestamp + 1 hours));
    }

    function _accept(uint64 offerId) internal returns (uint64 loanId) {
        vm.prank(borrower);
        loanId = market.acceptOffer(offerId);
    }

    function _pay(uint64 loanId) internal {
        vm.prank(borrower);
        loans.payInstallment(loanId);
    }

    function _fullStack() internal returns (uint64 loanId, uint64 requestId) {
        LenderVault vault = _vault();
        _agent(vault);
        _fundPool(100_000e6);
        requestId = _request();
        uint64 offerId = _offer(requestId, 1200);
        loanId = _accept(offerId);
    }
}
