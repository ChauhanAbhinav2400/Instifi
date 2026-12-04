// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Associates the calling contract with an HTS token on chain 296.
/// @dev No-op on other chains. Idempotent.
library HtsAssociation {
    address internal constant HTS_SYSTEM_CONTRACT = address(0x167);
    int64 internal constant SUCCESS = 22;
    int64 internal constant TOKEN_ALREADY_ASSOCIATED = 194;

    error HtsAssociation__CallFailed();
    error HtsAssociation__Rejected(int64 responseCode);

    function associate(address token) internal {
        if (block.chainid != 296) return;

        (bool ok, bytes memory result) = HTS_SYSTEM_CONTRACT.call(
            abi.encodeWithSignature("associateToken(address,address)", address(this), token)
        );
        if (!ok || result.length < 32) revert HtsAssociation__CallFailed();

        int64 code = abi.decode(result, (int64));
        if (code != SUCCESS && code != TOKEN_ALREADY_ASSOCIATED) {
            revert HtsAssociation__Rejected(code);
        }
    }
}
