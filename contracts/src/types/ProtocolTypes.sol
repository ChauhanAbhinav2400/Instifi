// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

enum RequestStatus {
    NONE,
    OPEN,
    FUNDED,
    CANCELLED,
    EXPIRED
}

enum OfferStatus {
    NONE,
    RESERVED,
    ACCEPTED,
    CANCELLED,
    REJECTED,
    EXPIRED,
    REPLACED
}

enum LoanStatus {
    NONE,
    ACTIVE,
    REPAID,
    DEFAULTED,
    LIQUIDATED
}

enum AgentStatus {
    NONE,
    ACTIVE,
    PAUSED,
    RETIRED
}

struct Request {
    address borrower;
    uint32 durationMonths;
    uint16 maxAprBps;
    RequestStatus status;
    uint8 reserved;
    uint64 createdAt;
    uint64 expiresAt;
    uint64 loanId;
    uint256 principal;
    uint256 maxMonthlyPayment;
    uint256 maxCollateralAmount;
}

struct Offer {
    address vault;
    uint16 aprBps;
    uint8 installmentCount;
    OfferStatus status;
    uint8 reserved;
    uint64 requestId;
    uint64 agentId;
    uint64 expiresAt;
    uint64 createdAt;
    uint256 emiAmount;
    uint256 totalRepayment;
    uint256 collateralAmountRequired;
}

struct Loan {
    address borrower;
    uint16 aprBps;
    uint8 installmentCount;
    LoanStatus status;
    uint64 startedAt;
    address vault;
    uint32 paidCount;
    uint64 requestId;
    uint256 principal;
    uint256 emiAmount;
    uint256 totalRepayment;
    uint256 collateralAmount;
    uint256 principalPaid;
    uint256 interestPaid;
    uint256 paid;
    uint256 recovery;
    uint256 badDebt;
}

struct Installment {
    uint256 principal;
    uint256 interest;
    uint64 dueAt;
    uint64 paidAt;
}

struct Agent {
    address operator;
    address runtime;
    address vault;
    AgentStatus status;
    uint64 registeredAt;
    uint64 updatedAt;
    string metadataURI;
}