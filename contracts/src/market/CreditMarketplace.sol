// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {
    Request,
    Offer,
    RequestStatus,
    OfferStatus,
    Agent
} from "../types/ProtocolTypes.sol";
import {IInstiFiOracle} from "../interfaces/IInstiFiOracle.sol";
import {ILenderAgentRegistry} from "../interfaces/ILenderAgentRegistry.sol";
import {ILoanManager} from "../interfaces/ILoanManager.sol";
import {ICollateralEscrow} from "../interfaces/ICollateralEscrow.sol";
import {ILenderVault} from "../interfaces/ILenderVault.sol";
import {Finance} from "../libraries/Finance.sol";

contract CreditMarketplace is ReentrancyGuard {
    uint256 public constant BPS = 10_000;
    uint256 public constant MIN_PRINCIPAL = 1e6;
    uint256 public constant MAX_PRINCIPAL = 1e15;
    uint256 public constant MAX_COLLATERAL = 1e24;
    uint16 public constant MAX_APR_BPS = 10_000;
    uint8 public constant MAX_MONTHS = 36;
    uint64 public constant MIN_REQUEST_DURATION = 5 minutes;
    uint64 public constant MAX_REQUEST_DURATION = 7 days;
    uint64 public constant MIN_OFFER_DURATION = 60 seconds;

    IERC20 public immutable loanToken;
    IERC20 public immutable collateralToken;
    IInstiFiOracle public immutable oracle;
    ILenderAgentRegistry public immutable registry;
    ILoanManager public immutable loans;
    ICollateralEscrow public immutable escrow;
    uint16 public immutable maxLtvBps;

    uint64 public requestCount;
    uint64 public offerCount;

    mapping(uint64 => Request) private _requests;
    mapping(uint64 => Offer) private _offers;
    mapping(uint64 => uint64[]) private _requestOffers;
    mapping(uint64 => mapping(uint64 => uint64)) public activeOffer;
    mapping(uint64 => bytes32) public requestTermsHash;
    mapping(uint64 => bytes32) public offerTermsHash;

    event RequestCreated(uint64 indexed requestId, address indexed borrower, bytes32 termsHash);
    event RequestStatusChanged(uint64 indexed requestId, RequestStatus status, uint64 indexed loanId);
    event OfferSubmitted(
        uint64 indexed offerId, uint64 indexed requestId, uint64 indexed agentId, bytes32 termsHash
    );
    event OfferStatusChanged(uint64 indexed offerId, uint64 indexed requestId, OfferStatus status);
    event OfferReplaced(uint64 indexed previousOfferId, uint64 indexed offerId, uint64 indexed requestId);
    event OfferAccepted(
        uint64 indexed offerId, uint64 indexed requestId, uint64 indexed loanId, address borrower
    );

    error Marketplace__DisbursementShort(uint256 expected, uint256 received);
    error Marketplace__InvalidPrincipal(uint256 principal);
    error Marketplace__InvalidDuration(uint8 durationMonths);
    error Marketplace__InvalidApr(uint16 aprBps);
    error Marketplace__InvalidAmount();
    error Marketplace__InvalidCollateral(uint256 amount);
    error Marketplace__InvalidExpiry(uint64 expiresAt, uint64 nowTimestamp);
    error Marketplace__RequestNotOpen(uint64 requestId, RequestStatus status);
    error Marketplace__RequestExpired(uint64 requestId, uint64 expiresAt);
    error Marketplace__RequestNotExpired(uint64 requestId, uint64 expiresAt);
    error Marketplace__OfferNotReserved(uint64 offerId, OfferStatus status);
    error Marketplace__OfferExpired(uint64 offerId, uint64 expiresAt);
    error Marketplace__OfferNotExpired(uint64 offerId, uint64 expiresAt);
    error Marketplace__OfferStillLive(uint64 offerId);
    error Marketplace__AgentNotEligible(uint64 agentId);
    error Marketplace__DuplicateActiveOffer(uint64 requestId, uint64 agentId, uint64 offerId);
    error Marketplace__BorrowerLimitExceeded();
    error Marketplace__CollateralUnsafe(uint256 totalRepayment, uint256 collateralValue);
    error Marketplace__NotBorrower(uint64 requestId, address caller);
    error Marketplace__NotAgentController(uint64 offerId, address caller);
    error Marketplace__InvalidAddress(address value);
    error Marketplace__InvalidDecimals(address token, uint8 decimals);
    error Marketplace__InvalidMaxLtv(uint16 maxLtvBps);
    error Marketplace__InvalidLoanManager(address loans);

    constructor(
        address loanToken_,
        address collateralToken_,
        address oracle_,
        address registry_,
        address loans_,
        uint16 maxLtvBps_
    ) {
        if (
            loanToken_ == address(0) || collateralToken_ == address(0) || oracle_ == address(0)
                || registry_ == address(0) || loans_ == address(0)
        ) revert Marketplace__InvalidAddress(address(0));
        if (IERC20Metadata(loanToken_).decimals() != 6) {
            revert Marketplace__InvalidDecimals(loanToken_, IERC20Metadata(loanToken_).decimals());
        }
        if (IERC20Metadata(collateralToken_).decimals() != 18) {
            revert Marketplace__InvalidDecimals(
                collateralToken_, IERC20Metadata(collateralToken_).decimals()
            );
        }
        if (maxLtvBps_ == 0 || maxLtvBps_ > BPS) revert Marketplace__InvalidMaxLtv(maxLtvBps_);
        if (loans_.code.length == 0) revert Marketplace__InvalidLoanManager(loans_);

        loanToken = IERC20(loanToken_);
        collateralToken = IERC20(collateralToken_);
        oracle = IInstiFiOracle(oracle_);
        registry = ILenderAgentRegistry(registry_);
        loans = ILoanManager(loans_);
        escrow = ILoanManager(loans_).escrow();
        maxLtvBps = maxLtvBps_;
    }

    function createRequest(
        uint256 principal,
        uint8 durationMonths,
        uint16 maxAprBps,
        uint256 maxMonthlyPayment,
        uint256 maxCollateralAmount,
        uint64 expiresAt
    ) external returns (uint64 requestId) {
        if (principal < MIN_PRINCIPAL || principal > MAX_PRINCIPAL) {
            revert Marketplace__InvalidPrincipal(principal);
        }
        if (durationMonths == 0 || durationMonths > MAX_MONTHS) {
            revert Marketplace__InvalidDuration(durationMonths);
        }
        if (maxAprBps > MAX_APR_BPS) revert Marketplace__InvalidApr(maxAprBps);
        if (maxMonthlyPayment == 0) revert Marketplace__InvalidAmount();
        if (maxCollateralAmount == 0 || maxCollateralAmount > MAX_COLLATERAL) {
            revert Marketplace__InvalidCollateral(maxCollateralAmount);
        }
        if (expiresAt < block.timestamp + MIN_REQUEST_DURATION || expiresAt > block.timestamp + MAX_REQUEST_DURATION) {
            revert Marketplace__InvalidExpiry(expiresAt, uint64(block.timestamp));
        }

        requestId = ++requestCount;
        _requests[requestId] = Request({
            borrower: msg.sender,
            durationMonths: durationMonths,
            maxAprBps: maxAprBps,
            status: RequestStatus.OPEN,
            reserved: 0,
            createdAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            loanId: 0,
            principal: principal,
            maxMonthlyPayment: maxMonthlyPayment,
            maxCollateralAmount: maxCollateralAmount
        });
        bytes32 termsHash = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                requestId,
                msg.sender,
                principal,
                durationMonths,
                maxAprBps,
                maxMonthlyPayment,
                maxCollateralAmount,
                expiresAt,
                uint64(block.timestamp),
                address(loanToken),
                address(collateralToken)
            )
        );
        requestTermsHash[requestId] = termsHash;
        emit RequestCreated(requestId, msg.sender, termsHash);
    }

    function submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt)
        external
        nonReentrant
        returns (uint64 offerId)
    {
        return _submitOffer(requestId, aprBps, collateralAmount, expiresAt);
    }

    struct OfferDraft {
        uint64 requestId;
        uint16 aprBps;
        uint256 collateralAmount;
        uint64 expiresAt;
        uint64 agentId;
        address vault;
        uint256 emi;
        uint256 total;
    }

    function _submitOffer(uint64 requestId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt)
        private
        returns (uint64 offerId)
    {
        return _submitOfferAs(requestId, _eligibleAgent(), aprBps, collateralAmount, expiresAt);
    }

    /// @dev The operator may act on behalf of its agent, so the submitting agent
    /// is passed in rather than re-derived from msg.sender. Deriving it made an
    /// operator-initiated replaceOffer revert with AgentNotEligible(0).
    function _submitOfferAs(
        uint64 requestId,
        uint64 agentId,
        uint16 aprBps,
        uint256 collateralAmount,
        uint64 expiresAt
    ) private returns (uint64 offerId) {
        OfferDraft memory draft = OfferDraft({
            requestId: requestId,
            aprBps: aprBps,
            collateralAmount: collateralAmount,
            expiresAt: expiresAt,
            agentId: agentId,
            vault: address(0),
            emi: 0,
            total: 0
        });
        Request storage request = _requests[requestId];
        _validateRequest(requestId, request);
        if (!registry.isEligible(agentId)) revert Marketplace__AgentNotEligible(agentId);
        if (activeOffer[requestId][agentId] != 0) {
            revert Marketplace__DuplicateActiveOffer(requestId, agentId, activeOffer[requestId][agentId]);
        }
        _priceOffer(request, draft);
        _validateCollateral(request, draft);
        Agent memory agent = registry.getAgent(agentId);
        draft.vault = agent.vault;
        offerId = _recordOffer(draft);
        ILenderVault(draft.vault).reserve(offerId, request.principal);
        emit OfferSubmitted(offerId, requestId, agentId, offerTermsHash[offerId]);
    }

    function _validateRequest(uint64 requestId, Request storage request) private view {
        if (request.status != RequestStatus.OPEN) {
            revert Marketplace__RequestNotOpen(requestId, request.status);
        }
        if (block.timestamp >= request.expiresAt) {
            revert Marketplace__RequestExpired(requestId, request.expiresAt);
        }
    }

    function _eligibleAgent() private view returns (uint64 agentId) {
        agentId = registry.agentIdOfWallet(msg.sender);
        if (agentId == 0 || !registry.isEligible(agentId)) {
            revert Marketplace__AgentNotEligible(agentId);
        }
    }

    function _priceOffer(Request storage request, OfferDraft memory draft) private view {
        if (draft.aprBps > request.maxAprBps) revert Marketplace__InvalidApr(draft.aprBps);
        uint256 finalAmount;
        (draft.emi, draft.total, finalAmount) =
            Finance.terms(request.principal, draft.aprBps, uint8(request.durationMonths));
        if (draft.emi > request.maxMonthlyPayment || finalAmount > request.maxMonthlyPayment) {
            revert Marketplace__BorrowerLimitExceeded();
        }
        if (draft.expiresAt <= block.timestamp || draft.expiresAt > request.expiresAt) {
            revert Marketplace__InvalidExpiry(draft.expiresAt, uint64(block.timestamp));
        }
    }

    function _validateCollateral(Request storage request, OfferDraft memory draft) private view {
        if (draft.collateralAmount == 0 || draft.collateralAmount > request.maxCollateralAmount) {
            revert Marketplace__InvalidCollateral(draft.collateralAmount);
        }
        uint256 collateralValue = oracle.value(draft.collateralAmount);
        if (draft.total * BPS > collateralValue * maxLtvBps) {
            revert Marketplace__CollateralUnsafe(draft.total, collateralValue);
        }
    }

    function _recordOffer(OfferDraft memory draft) private returns (uint64 offerId) {
        offerId = ++offerCount;
        _offers[offerId] = Offer({
            vault: draft.vault,
            aprBps: draft.aprBps,
            installmentCount: uint8(_requests[draft.requestId].durationMonths),
            status: OfferStatus.RESERVED,
            reserved: 0,
            requestId: draft.requestId,
            agentId: draft.agentId,
            expiresAt: draft.expiresAt,
            createdAt: uint64(block.timestamp),
            emiAmount: draft.emi,
            totalRepayment: draft.total,
            collateralAmountRequired: draft.collateralAmount
        });
        activeOffer[draft.requestId][draft.agentId] = offerId;
        _requestOffers[draft.requestId].push(offerId);
        offerTermsHash[offerId] = keccak256(
            abi.encode(
                block.chainid,
                address(this),
                offerId,
                draft.requestId,
                draft.agentId,
                draft.vault,
                draft.aprBps,
                draft.emi,
                draft.total,
                draft.collateralAmount,
                draft.expiresAt
            )
        );
    }

    function replaceOffer(uint64 previousOfferId, uint16 aprBps, uint256 collateralAmount, uint64 expiresAt)
        external
        nonReentrant
        returns (uint64 offerId)
    {
        Offer storage previous = _offers[previousOfferId];
        if (previous.status != OfferStatus.RESERVED) {
            revert Marketplace__OfferNotReserved(previousOfferId, previous.status);
        }
        _requireAgentController(previousOfferId, previous.agentId);
        uint64 requestId = previous.requestId;
        address vault = previous.vault;

        previous.status = OfferStatus.REPLACED;
        activeOffer[requestId][previous.agentId] = 0;
        emit OfferStatusChanged(previousOfferId, requestId, OfferStatus.REPLACED);
        ILenderVault(vault).releaseReservation(previousOfferId);

        offerId = _submitOfferAs(requestId, previous.agentId, aprBps, collateralAmount, expiresAt);
        emit OfferReplaced(previousOfferId, offerId, requestId);
    }

    function cancelOffer(uint64 offerId) external nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.status != OfferStatus.RESERVED) {
            revert Marketplace__OfferNotReserved(offerId, offer.status);
        }
        _requireAgentController(offerId, offer.agentId);
        _release(offerId, OfferStatus.CANCELLED);
    }

    function rejectOffer(uint64 offerId) external nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.status != OfferStatus.RESERVED) {
            revert Marketplace__OfferNotReserved(offerId, offer.status);
        }
        Request storage request = _requests[offer.requestId];
        if (msg.sender != request.borrower) {
            revert Marketplace__NotBorrower(offer.requestId, msg.sender);
        }
        _release(offerId, OfferStatus.REJECTED);
    }

    function expireOffer(uint64 offerId) external nonReentrant {
        Offer storage offer = _offers[offerId];
        if (offer.status != OfferStatus.RESERVED) {
            revert Marketplace__OfferNotReserved(offerId, offer.status);
        }
        if (block.timestamp < offer.expiresAt) {
            revert Marketplace__OfferNotExpired(offerId, offer.expiresAt);
        }
        _release(offerId, OfferStatus.EXPIRED);
    }

    function releaseStaleOffer(uint64 offerId) external nonReentrant returns (bool released) {
        Offer storage offer = _offers[offerId];
        if (offer.status != OfferStatus.RESERVED) return false;
        Request storage request = _requests[offer.requestId];
        bool live = request.status == RequestStatus.OPEN && block.timestamp < request.expiresAt
            && block.timestamp < offer.expiresAt && registry.isEligible(offer.agentId);
        if (live) revert Marketplace__OfferStillLive(offerId);
        OfferStatus status = block.timestamp >= offer.expiresAt ? OfferStatus.EXPIRED : OfferStatus.CANCELLED;
        _release(offerId, status);
        return true;
    }

    function cancelRequest(uint64 requestId) external nonReentrant {
        Request storage request = _requests[requestId];
        if (request.status != RequestStatus.OPEN) {
            revert Marketplace__RequestNotOpen(requestId, request.status);
        }
        if (msg.sender != request.borrower) revert Marketplace__NotBorrower(requestId, msg.sender);
        request.status = RequestStatus.CANCELLED;
        emit RequestStatusChanged(requestId, RequestStatus.CANCELLED, 0);
    }

    function expireRequest(uint64 requestId) external nonReentrant {
        Request storage request = _requests[requestId];
        if (request.status != RequestStatus.OPEN) {
            revert Marketplace__RequestNotOpen(requestId, request.status);
        }
        if (block.timestamp < request.expiresAt) {
            revert Marketplace__RequestNotExpired(requestId, request.expiresAt);
        }
        request.status = RequestStatus.EXPIRED;
        emit RequestStatusChanged(requestId, RequestStatus.EXPIRED, 0);
    }

    function acceptOffer(uint64 offerId) external nonReentrant returns (uint64 loanId) {
        Offer storage offer = _offers[offerId];
        Request storage request = _requests[offer.requestId];
        _checkAcceptable(offerId, offer, request);
        _checkAcceptCollateral(offer);
        loanId = _settle(offerId, offer, request);
    }

    function _checkAcceptable(uint64 offerId, Offer storage offer, Request storage request) private view {
        if (msg.sender != request.borrower) {
            revert Marketplace__NotBorrower(offer.requestId, msg.sender);
        }
        if (request.status != RequestStatus.OPEN) {
            revert Marketplace__RequestNotOpen(offer.requestId, request.status);
        }
        if (block.timestamp >= request.expiresAt) {
            revert Marketplace__RequestExpired(offer.requestId, request.expiresAt);
        }
        if (offer.status != OfferStatus.RESERVED) {
            revert Marketplace__OfferNotReserved(offerId, offer.status);
        }
        if (block.timestamp >= offer.expiresAt) {
            revert Marketplace__OfferExpired(offerId, offer.expiresAt);
        }
        if (!registry.isEligible(offer.agentId)) revert Marketplace__AgentNotEligible(offer.agentId);
    }

    function _checkAcceptCollateral(Offer storage offer) private view {
        uint256 collateralValue = oracle.value(offer.collateralAmountRequired);
        if (offer.totalRepayment * BPS > collateralValue * maxLtvBps) {
            revert Marketplace__CollateralUnsafe(offer.totalRepayment, collateralValue);
        }
    }

    function _settle(uint64 offerId, Offer storage offer, Request storage request)
        private
        returns (uint64 loanId)
    {
        request.status = RequestStatus.FUNDED;
        offer.status = OfferStatus.ACCEPTED;
        activeOffer[offer.requestId][offer.agentId] = 0;

        loanId = loans.createLoan(
            offer.requestId,
            request.borrower,
            offer.vault,
            request.principal,
            offer.aprBps,
            offer.installmentCount,
            offer.collateralAmountRequired
        );
        request.loanId = loanId;
        // The loan and its collateral lock exist only if the borrower is paid.
        uint256 balanceBefore = loanToken.balanceOf(request.borrower);
        ILenderVault(offer.vault).disburse(offerId, request.borrower);
        uint256 received = loanToken.balanceOf(request.borrower) - balanceBefore;
        if (received < request.principal) {
            revert Marketplace__DisbursementShort(request.principal, received);
        }

        emit OfferStatusChanged(offerId, offer.requestId, OfferStatus.ACCEPTED);
        emit RequestStatusChanged(offer.requestId, RequestStatus.FUNDED, loanId);
        emit OfferAccepted(offerId, offer.requestId, loanId, request.borrower);
    }

    function quote(uint256 principal, uint16 aprBps, uint8 durationMonths)
        external
        pure
        returns (uint256 emi, uint256 total, uint256 finalAmount)
    {
        return Finance.terms(principal, aprBps, durationMonths);
    }

    function getRequest(uint64 requestId) external view returns (Request memory) {
        return _requests[requestId];
    }

    function getOffer(uint64 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    function getRequestOffers(uint64 requestId) external view returns (uint64[] memory) {
        return _requestOffers[requestId];
    }

    function getRequestOfferCount(uint64 requestId) external view returns (uint256) {
        return _requestOffers[requestId].length;
    }

    function _requireAgentController(uint64 offerId, uint64 agentId) private view {
        Agent memory agent = registry.getAgent(agentId);
        if (msg.sender != agent.runtime && msg.sender != agent.operator) {
            revert Marketplace__NotAgentController(offerId, msg.sender);
        }
    }

    function _release(uint64 offerId, OfferStatus status) private {
        Offer storage offer = _offers[offerId];
        uint64 requestId = offer.requestId;
        uint64 agentId = offer.agentId;
        address vault = offer.vault;
        offer.status = status;
        activeOffer[requestId][agentId] = 0;
        ILenderVault(vault).releaseReservation(offerId);
        emit OfferStatusChanged(offerId, requestId, status);
    }
}
