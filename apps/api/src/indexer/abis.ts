// Generated from contracts/out. Re-run scripts/compile.ts and this extraction when events change.
export const EVENT_ABIS = {
  "CreditMarketplace": [
    {
      "type": "event",
      "name": "OfferAccepted",
      "inputs": [
        {
          "name": "offerId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "borrower",
          "type": "address",
          "indexed": false,
          "internalType": "address"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "OfferReplaced",
      "inputs": [
        {
          "name": "previousOfferId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "offerId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "OfferStatusChanged",
      "inputs": [
        {
          "name": "offerId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "status",
          "type": "uint8",
          "indexed": false,
          "internalType": "enum OfferStatus"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "OfferSubmitted",
      "inputs": [
        {
          "name": "offerId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "termsHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "RequestCreated",
      "inputs": [
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "borrower",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        },
        {
          "name": "termsHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "RequestStatusChanged",
      "inputs": [
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "status",
          "type": "uint8",
          "indexed": false,
          "internalType": "enum RequestStatus"
        },
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        }
      ],
      "anonymous": false
    }
  ],
  "InstallmentLoan": [
    {
      "type": "event",
      "name": "InstallmentPaid",
      "inputs": [
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "paidCount",
          "type": "uint32",
          "indexed": false,
          "internalType": "uint32"
        },
        {
          "name": "amount",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "principal",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "interest",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "paidAt",
          "type": "uint64",
          "indexed": false,
          "internalType": "uint64"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "LoanCreated",
      "inputs": [
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "requestId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "borrower",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        },
        {
          "name": "vault",
          "type": "address",
          "indexed": false,
          "internalType": "address"
        },
        {
          "name": "principal",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "totalRepayment",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "collateralAmount",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "termsHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "LoanLiquidated",
      "inputs": [
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "recovery",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "badDebt",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "principalRecovered",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "interestRecovered",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "principalWrittenOff",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        },
        {
          "name": "interestWrittenOff",
          "type": "uint256",
          "indexed": false,
          "internalType": "uint256"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "LoanStatusChanged",
      "inputs": [
        {
          "name": "loanId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "status",
          "type": "uint8",
          "indexed": false,
          "internalType": "enum LoanStatus"
        }
      ],
      "anonymous": false
    }
  ],
  "LenderAgentRegistry": [
    {
      "type": "event",
      "name": "AgentProfileUpdated",
      "inputs": [
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "metadataURIHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "AgentRegistered",
      "inputs": [
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "operator",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        },
        {
          "name": "runtime",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        },
        {
          "name": "vault",
          "type": "address",
          "indexed": false,
          "internalType": "address"
        },
        {
          "name": "metadataURIHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "AgentStatusChanged",
      "inputs": [
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "status",
          "type": "uint8",
          "indexed": false,
          "internalType": "enum AgentStatus"
        }
      ],
      "anonymous": false
    },
    {
      "type": "event",
      "name": "RuntimeRotated",
      "inputs": [
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "previousRuntime",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        },
        {
          "name": "newRuntime",
          "type": "address",
          "indexed": true,
          "internalType": "address"
        }
      ],
      "anonymous": false
    }
  ],
  "MetadataRegistry": [
    {
      "type": "event",
      "name": "HashesSet",
      "inputs": [
        {
          "name": "agentId",
          "type": "uint64",
          "indexed": true,
          "internalType": "uint64"
        },
        {
          "name": "metadataHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        },
        {
          "name": "policyHash",
          "type": "bytes32",
          "indexed": false,
          "internalType": "bytes32"
        },
        {
          "name": "updatedAt",
          "type": "uint64",
          "indexed": false,
          "internalType": "uint64"
        }
      ],
      "anonymous": false
    }
  ]
} as const;
