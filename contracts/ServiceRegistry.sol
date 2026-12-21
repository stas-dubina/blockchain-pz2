// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IServiceRegistry} from "./IServiceRegistry.sol";

/// @notice Assigns service roles and counts completed services.
contract ServiceRegistry is AccessControl, IServiceRegistry {
    bytes32 public constant CUSTOMER_ROLE = keccak256("CUSTOMER_ROLE");
    bytes32 public constant PROVIDER_ROLE = keccak256("PROVIDER_ROLE");
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");
    bytes32 public constant RECORDER_ROLE = keccak256("RECORDER_ROLE");

    mapping(address => uint256) public completedServices;
    event ServiceRecorded(address indexed provider, uint256 newTotal);
    error InvalidAdmin();

    /// @param admin Account that manages service roles.
    constructor(address admin) {
        if (admin == address(0)) revert InvalidAdmin();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @inheritdoc IServiceRegistry
    function hasRole(bytes32 role, address account)
        public view override(AccessControl, IServiceRegistry) returns (bool)
    {
        return super.hasRole(role, account);
    }

    /// @inheritdoc IServiceRegistry
    function recordCompletion(address provider) external onlyRole(RECORDER_ROLE) {
        uint256 newTotal = ++completedServices[provider];
        emit ServiceRecorded(provider, newTotal);
    }
}
