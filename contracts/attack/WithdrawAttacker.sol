// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {EquipmentEscrow} from "../EquipmentEscrow.sol";
import {ITokenReceiver} from "./CallbackToken.sol";

/// @notice Provider contract that calls a withdrawal function again while receiving tokens.
contract WithdrawAttacker is ITokenReceiver {
    EquipmentEscrow private immutable escrow;
    IERC20 private immutable token;
    bytes4 private withdrawal;

    constructor(EquipmentEscrow target) {
        escrow = target;
        token = target.token();
    }

    /// @notice Submits a report so that the customer credits this contract for one real order.
    function deliver(uint256 id, bytes32 report) external {
        escrow.deliver(id, report);
    }

    /// @notice Starts the attack against the withdrawal function with the given selector.
    function attack(bytes4 selector) external {
        withdrawal = selector;
        _withdraw();
    }

    /// @inheritdoc ITokenReceiver
    function tokensReceived(uint256 amount) external {
        if (token.balanceOf(address(escrow)) >= amount) _withdraw();
    }

    function _withdraw() private {
        Address.functionCall(address(escrow), abi.encodePacked(withdrawal));
    }
}
