// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Agent, AgentStatus} from "../types/ProtocolTypes.sol";
import {ILenderAgentRegistry} from "../interfaces/ILenderAgentRegistry.sol";

contract MetadataRegistry {
    struct Hashes {
        bytes32 metadataHash;
        bytes32 policyHash;
        uint64 updatedAt;
    }

    ILenderAgentRegistry public immutable registry;
    mapping(uint64 => Hashes) private _hashes;

    event HashesSet(uint64 indexed agentId, bytes32 metadataHash, bytes32 policyHash, uint64 updatedAt);

    error Metadata__UnknownAgent(uint64 agentId);
    error Metadata__NotOperator(uint64 agentId, address caller);
    error Metadata__AgentRetired(uint64 agentId);
    error Metadata__ZeroHash();

    constructor(address registry_) {
        if (registry_ == address(0) || registry_.code.length == 0) {
            revert Metadata__UnknownAgent(0);
        }
        registry = ILenderAgentRegistry(registry_);
    }

    function setHashes(uint64 agentId, bytes32 metadataHash, bytes32 policyHash) external {
        Agent memory agent = registry.getAgent(agentId);
        if (agent.operator == address(0)) revert Metadata__UnknownAgent(agentId);
        if (agent.operator != msg.sender) revert Metadata__NotOperator(agentId, msg.sender);
        if (agent.status == AgentStatus.RETIRED) revert Metadata__AgentRetired(agentId);
        if (metadataHash == bytes32(0) || policyHash == bytes32(0)) revert Metadata__ZeroHash();
        _hashes[agentId] =
            Hashes({metadataHash: metadataHash, policyHash: policyHash, updatedAt: uint64(block.timestamp)});
        emit HashesSet(agentId, metadataHash, policyHash, uint64(block.timestamp));
    }

    function hasHashes(uint64 agentId) external view returns (bool) {
        Hashes memory entry = _hashes[agentId];
        return entry.metadataHash != bytes32(0) && entry.policyHash != bytes32(0);
    }

    function metadataHashOf(uint64 agentId) external view returns (bytes32) {
        return _hashes[agentId].metadataHash;
    }

    function policyHashOf(uint64 agentId) external view returns (bytes32) {
        return _hashes[agentId].policyHash;
    }

    function hashesOf(uint64 agentId) external view returns (Hashes memory) {
        return _hashes[agentId];
    }
}
