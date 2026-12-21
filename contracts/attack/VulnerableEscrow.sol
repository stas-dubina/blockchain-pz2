// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EquipmentEscrow} from "../EquipmentEscrow.sol";

/// @notice Deliberately vulnerable copy for the attack exercise. Never deploy it to a public network.
contract VulnerableEscrow is EquipmentEscrow {
    using SafeERC20 for IERC20;

    constructor(address tokenAddress, address registryAddress, address admin)
        EquipmentEscrow(tokenAddress, registryAddress, admin)
    {}

    /// @notice Copy of withdraw that pays before clearing the credit and has no reentrancy guard.
    function withdrawUnsafe() external {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        token.safeTransfer(msg.sender, amount);
        claimable[msg.sender] = 0;
        emit Withdrawal(msg.sender, amount);
    }
}
