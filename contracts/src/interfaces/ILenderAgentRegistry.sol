// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Agent} from "../types/ProtocolTypes.sol";

interface ILenderAgentRegistry {
    function getAgent(uint64 agentId) external view returns (Agent memory);
    function agentIdOfWallet(address runtime) external view returns (uint64);
    function isEligible(uint64 agentId) external view returns (bool);
}
