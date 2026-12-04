// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {LenderVault} from "./LenderVault.sol";

contract LenderVaultFactory {
    address public immutable loanToken;
    address public immutable marketplace;
    address public immutable loanManager;

    mapping(address => address[]) private _vaultsOf;
    mapping(address => bool) public isVault;
    address[] private _allVaults;

    event VaultCreated(address indexed vault, address indexed operator, uint256 index);

    error VaultFactory__InvalidAddress(address value);
    error VaultFactory__InvalidTokenDecimals(address token, uint8 decimals);

    constructor(address loanToken_, address marketplace_, address loanManager_) {
        if (
            loanToken_ == address(0) || loanToken_.code.length == 0 || marketplace_ == address(0)
                || marketplace_.code.length == 0 || loanManager_ == address(0)
                || loanManager_.code.length == 0
        ) revert VaultFactory__InvalidAddress(loanToken_);
        uint8 decimals_ = IERC20Metadata(loanToken_).decimals();
        if (decimals_ != 6) revert VaultFactory__InvalidTokenDecimals(loanToken_, decimals_);
        loanToken = loanToken_;
        marketplace = marketplace_;
        loanManager = loanManager_;
    }

    function createVault() external returns (address vault) {
        vault = address(new LenderVault(loanToken, msg.sender, marketplace, loanManager));
        LenderVault(vault).associate();
        isVault[vault] = true;
        uint256 index = _allVaults.length;
        _vaultsOf[msg.sender].push(vault);
        _allVaults.push(vault);
        emit VaultCreated(vault, msg.sender, index);
    }

    function vaultsOf(address operator) external view returns (address[] memory) {
        return _vaultsOf[operator];
    }

    function allVaults() external view returns (address[] memory) {
        return _allVaults;
    }

    function vaultCount() external view returns (uint256) {
        return _allVaults.length;
    }
}
