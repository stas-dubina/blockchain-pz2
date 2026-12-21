// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Fixed-supply payment token for the equipment service demonstration.
contract ServiceToken is ERC20 {
    /// @param initialOwner Receives the initial supply in base units.
    /// @param initialSupply Total supply in base units.
    constructor(address initialOwner, uint256 initialSupply) ERC20("Service Credit", "SVC") {
        _mint(initialOwner, initialSupply);
    }
}
