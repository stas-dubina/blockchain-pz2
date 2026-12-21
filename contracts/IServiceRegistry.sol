// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IServiceRegistry {
    /// @notice Reports whether an account holds a service role.
    function hasRole(bytes32 role, address account) external view returns (bool);

    /// @notice Adds one successfully paid service to a provider's reputation.
    function recordCompletion(address provider) external;
}
