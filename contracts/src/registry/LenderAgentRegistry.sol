// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Agent, AgentStatus} from "../types/ProtocolTypes.sol";
import {ILenderVault} from "../interfaces/ILenderVault.sol";

interface IVaultFactory {
    function isVault(address vault) external view returns (bool);
    function loanToken() external view returns (address);
}

contract LenderAgentRegistry {
    address public immutable loanToken;
    /// Deploys the registry; may install the vault factory once.
    address public immutable deployer;
    /// Only vaults created by this factory can back an agent. The factory is
    /// deployed after the marketplace, which needs this registry, so it is
    /// installed once after construction instead of passed in.
    address public vaultFactory;

    uint64 public agentCount;

    mapping(uint64 => Agent) private _agents;
    mapping(address => uint64) public agentIdOfWallet;
    mapping(address => uint64[]) private _agentsOfOperator;
    mapping(address => uint256) public consentNonce;

    event AgentRegistered(
        uint64 indexed agentId,
        address indexed operator,
        address indexed runtime,
        address vault,
        bytes32 metadataURIHash
    );
    event RuntimeRotated(uint64 indexed agentId, address indexed previousRuntime, address indexed newRuntime);
    event AgentProfileUpdated(uint64 indexed agentId, bytes32 metadataURIHash);
    event AgentStatusChanged(uint64 indexed agentId, AgentStatus status);
    event ConsentNonceUsed(address indexed operator, uint256 nonce);

    error Registry__ZeroAddress();
    error Registry__RuntimeEqualsOperator(address caller);
    error Registry__RuntimeAlreadyRegistered(address runtime, uint64 agentId);
    error Registry__InvalidVault(address vault);
    error Registry__VaultOperatorMismatch(address vault, address operator);
    error Registry__VaultTokenMismatch(address vault, address token);
    error Registry__InvalidMetadataURI(uint256 length);
    error Registry__InvalidDeadline(uint64 deadline, uint256 nowTimestamp);
    error Registry__InvalidConsent();
    error Registry__UnknownAgent(uint64 agentId);
    error Registry__NotOperator(uint64 agentId, address caller);
    error Registry__AgentRetired(uint64 agentId);
    error Registry__InvalidStatus(AgentStatus status);
    error Registry__NotDeployer(address caller);
    error Registry__VaultFactoryAlreadyInstalled(address factory);
    error Registry__VaultFactoryNotInstalled();
    error Registry__InvalidVaultFactory(address factory);

    constructor(address loanToken_) {
        if (loanToken_ == address(0) || loanToken_.code.length == 0) {
            revert Registry__ZeroAddress();
        }
        if (IERC20Metadata(loanToken_).decimals() != 6) {
            revert Registry__VaultTokenMismatch(address(0), loanToken_);
        }
        loanToken = loanToken_;
        deployer = msg.sender;
    }

    event VaultFactoryInstalled(address indexed factory);

    function installVaultFactory(address factory) external {
        if (msg.sender != deployer) revert Registry__NotDeployer(msg.sender);
        if (vaultFactory != address(0)) revert Registry__VaultFactoryAlreadyInstalled(vaultFactory);
        if (factory == address(0) || factory.code.length == 0) revert Registry__InvalidVaultFactory(factory);
        if (IVaultFactory(factory).loanToken() != loanToken) revert Registry__InvalidVaultFactory(factory);
        vaultFactory = factory;
        emit VaultFactoryInstalled(factory);
    }

    function runtimeDigest(
        address operator,
        address runtime,
        uint64 agentId,
        address vault,
        bytes32 metadataURIHash,
        uint256 nonce,
        uint64 deadline
    ) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                operator,
                runtime,
                agentId,
                vault,
                metadataURIHash,
                nonce,
                deadline
            )
        );
    }

    function registerAgent(
        address runtime,
        address vault,
        string calldata metadataURI,
        uint64 deadline,
        bytes calldata consent
    ) external returns (uint64 agentId) {
        if (runtime == address(0) || vault == address(0)) revert Registry__ZeroAddress();
        if (runtime == msg.sender) revert Registry__RuntimeEqualsOperator(msg.sender);
        if (agentIdOfWallet[runtime] != 0) {
            revert Registry__RuntimeAlreadyRegistered(runtime, agentIdOfWallet[runtime]);
        }
        if (vaultFactory == address(0)) revert Registry__VaultFactoryNotInstalled();
        // A look-alike vault could pass every getter check below and then
        // never pay borrowers on disburse; only factory vaults are trusted.
        if (vault.code.length == 0 || !IVaultFactory(vaultFactory).isVault(vault)) {
            revert Registry__InvalidVault(vault);
        }
        if (ILenderVault(vault).operator() != msg.sender) {
            revert Registry__VaultOperatorMismatch(vault, msg.sender);
        }
        if (address(ILenderVault(vault).token()) != loanToken) {
            revert Registry__VaultTokenMismatch(vault, address(ILenderVault(vault).token()));
        }
        if (ILenderVault(vault).marketplace() == address(0) || ILenderVault(vault).loanManager() == address(0)) {
            revert Registry__InvalidVault(vault);
        }
        uint256 uriLength = bytes(metadataURI).length;
        if (uriLength == 0 || uriLength > 512) revert Registry__InvalidMetadataURI(uriLength);
        if (deadline < block.timestamp || deadline > block.timestamp + 1 hours) {
            revert Registry__InvalidDeadline(deadline, block.timestamp);
        }

        bytes32 digest = runtimeDigest(
            msg.sender,
            runtime,
            0,
            vault,
            keccak256(bytes(metadataURI)),
            consentNonce[msg.sender],
            deadline
        );
        (address recovered, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(digest), consent);
        if (err != ECDSA.RecoverError.NoError || recovered != runtime) {
            revert Registry__InvalidConsent();
        }

        agentId = ++agentCount;
        _agents[agentId] = Agent({
            operator: msg.sender,
            runtime: runtime,
            vault: vault,
            status: AgentStatus.ACTIVE,
            registeredAt: uint64(block.timestamp),
            updatedAt: uint64(block.timestamp),
            metadataURI: metadataURI
        });
        agentIdOfWallet[runtime] = agentId;
        _agentsOfOperator[msg.sender].push(agentId);
        consentNonce[msg.sender] += 1;

        emit AgentRegistered(agentId, msg.sender, runtime, vault, keccak256(bytes(metadataURI)));
        emit ConsentNonceUsed(msg.sender, consentNonce[msg.sender]);
    }

    function rotateRuntime(uint64 agentId, address newRuntime, uint64 deadline, bytes calldata consent)
        external
    {
        Agent storage agent = _agents[agentId];
        if (agent.operator == address(0)) revert Registry__UnknownAgent(agentId);
        if (agent.operator != msg.sender) revert Registry__NotOperator(agentId, msg.sender);
        if (agent.status == AgentStatus.RETIRED) revert Registry__AgentRetired(agentId);
        if (newRuntime == address(0)) revert Registry__ZeroAddress();
        if (newRuntime == msg.sender) revert Registry__RuntimeEqualsOperator(msg.sender);
        if (newRuntime == agent.runtime) revert Registry__RuntimeAlreadyRegistered(newRuntime, agentId);
        if (agentIdOfWallet[newRuntime] != 0) {
            revert Registry__RuntimeAlreadyRegistered(newRuntime, agentIdOfWallet[newRuntime]);
        }
        if (deadline < block.timestamp || deadline > block.timestamp + 1 hours) {
            revert Registry__InvalidDeadline(deadline, block.timestamp);
        }

        bytes32 digest = runtimeDigest(
            msg.sender,
            newRuntime,
            agentId,
            agent.vault,
            keccak256(bytes(agent.metadataURI)),
            consentNonce[msg.sender],
            deadline
        );
        (address recovered, ECDSA.RecoverError err,) =
            ECDSA.tryRecover(MessageHashUtils.toEthSignedMessageHash(digest), consent);
        if (err != ECDSA.RecoverError.NoError || recovered != newRuntime) {
            revert Registry__InvalidConsent();
        }

        address previous = agent.runtime;
        delete agentIdOfWallet[previous];
        agentIdOfWallet[newRuntime] = agentId;
        agent.runtime = newRuntime;
        agent.updatedAt = uint64(block.timestamp);
        consentNonce[msg.sender] += 1;

        emit RuntimeRotated(agentId, previous, newRuntime);
        emit ConsentNonceUsed(msg.sender, consentNonce[msg.sender]);
    }

    function updateProfile(uint64 agentId, string calldata metadataURI) external {
        Agent storage agent = _agents[agentId];
        if (agent.operator == address(0)) revert Registry__UnknownAgent(agentId);
        if (agent.operator != msg.sender) revert Registry__NotOperator(agentId, msg.sender);
        if (agent.status == AgentStatus.RETIRED) revert Registry__AgentRetired(agentId);
        uint256 uriLength = bytes(metadataURI).length;
        if (uriLength == 0 || uriLength > 512) revert Registry__InvalidMetadataURI(uriLength);
        agent.metadataURI = metadataURI;
        agent.updatedAt = uint64(block.timestamp);
        emit AgentProfileUpdated(agentId, keccak256(bytes(metadataURI)));
    }

    function setStatus(uint64 agentId, AgentStatus status) external {
        Agent storage agent = _agents[agentId];
        if (agent.operator == address(0)) revert Registry__UnknownAgent(agentId);
        if (agent.operator != msg.sender) revert Registry__NotOperator(agentId, msg.sender);
        if (agent.status == AgentStatus.RETIRED) revert Registry__AgentRetired(agentId);
        if (status != AgentStatus.ACTIVE && status != AgentStatus.PAUSED) {
            revert Registry__InvalidStatus(status);
        }
        if (status == agent.status) return;
        agent.status = status;
        agent.updatedAt = uint64(block.timestamp);
        emit AgentStatusChanged(agentId, status);
    }

    function retireAgent(uint64 agentId) external {
        Agent storage agent = _agents[agentId];
        if (agent.operator == address(0)) revert Registry__UnknownAgent(agentId);
        if (agent.operator != msg.sender) revert Registry__NotOperator(agentId, msg.sender);
        if (agent.status == AgentStatus.RETIRED) return;
        agent.status = AgentStatus.RETIRED;
        agent.updatedAt = uint64(block.timestamp);
        emit AgentStatusChanged(agentId, AgentStatus.RETIRED);
    }

    function isEligible(uint64 agentId) public view returns (bool) {
        return _agents[agentId].status == AgentStatus.ACTIVE;
    }

    function getAgent(uint64 agentId) external view returns (Agent memory) {
        return _agents[agentId];
    }

    function agentsOfOperator(address operator) external view returns (uint64[] memory) {
        return _agentsOfOperator[operator];
    }
}
