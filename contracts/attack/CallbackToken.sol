// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

interface ITokenReceiver {
    /// @notice Called after the contract receives tokens.
    function tokensReceived(uint256 amount) external;
}

/// @notice ERC-20 that notifies a receiving contract, similar to ERC-777.
contract CallbackToken is ERC20 {
    constructor(address initialOwner, uint256 initialSupply) ERC20("Callback Credit", "CBK") {
        _mint(initialOwner, initialSupply);
    }

    /// @notice Transfers tokens and then calls the recipient if it is a contract.
    function transfer(address to, uint256 amount) public override returns (bool) {
        super.transfer(to, amount);
        if (to.code.length > 0) ITokenReceiver(to).tokensReceived(amount);
        return true;
    }
}
