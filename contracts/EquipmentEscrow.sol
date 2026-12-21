// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IServiceRegistry} from "./IServiceRegistry.sol";

/// @notice Holds fixed-supply SVC deposits for equipment maintenance orders.
contract EquipmentEscrow is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status { Missing, Funded, Delivered, Disputed, Released, Refunded }

    struct Order {
        address customer;
        uint64 deliveryDeadline;
        Status status;
        address provider;
        uint64 reviewDeadline;
        bool reputationRecorded;
        address arbiter;
        uint96 amount;
        bytes32 passportId;
        bytes32 serviceReport;
    }

    IERC20 public immutable token;
    IServiceRegistry public immutable registry;
    uint64 public constant REVIEW_WINDOW = 3 days;
    uint256 public constant MAX_PAGE_SIZE = 25;
    uint256 public orderCount;

    mapping(uint256 => Order) private orders;
    mapping(address => uint256) public claimable;

    error InvalidConfiguration();
    error InvalidParticipants();
    error MissingRole(bytes32 role, address account);
    error InvalidAmount();
    error InvalidPassport();
    error InvalidReport();
    error InvalidDeadline();
    error UnknownOrder(uint256 id);
    error InvalidState(Status current);
    error WrongActor();
    error DeadlinePassed();
    error DeadlinePending();
    error InvalidPage();
    error NothingToWithdraw();
    error AlreadyRecorded();

    event OrderFunded(uint256 indexed id, address indexed customer, address indexed provider, bytes32 passportId, uint96 amount);
    event WorkDelivered(uint256 indexed id, bytes32 report, uint64 reviewDeadline);
    event DisputeOpened(uint256 indexed id, address indexed by);
    event OrderSettled(uint256 indexed id, address indexed beneficiary, Status status, uint96 amount);
    event Withdrawal(address indexed beneficiary, uint256 amount);
    event ReputationRecorded(uint256 indexed id, address indexed provider);

    /// @param tokenAddress Fixed-supply service ERC-20 deployed for this escrow.
    /// @param registryAddress Service registry used for role checks and reputation.
    /// @param admin Account authorized to pause and resume critical operations.
    constructor(address tokenAddress, address registryAddress, address admin) {
        if (tokenAddress.code.length == 0 || registryAddress.code.length == 0 || admin == address(0)) {
            revert InvalidConfiguration();
        }
        token = IERC20(tokenAddress);
        registry = IServiceRegistry(registryAddress);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
    }

    /// @notice Opens and funds a repair order after the customer approves a token allowance.
    function fund(address provider, address arbiter, bytes32 passportId, uint96 amount, uint64 deadline)
        external whenNotPaused nonReentrant returns (uint256 id)
    {
        if (
            provider == address(0) || arbiter == address(0) ||
            provider == msg.sender || arbiter == msg.sender || arbiter == provider
        ) revert InvalidParticipants();
        if (amount == 0) revert InvalidAmount();
        if (passportId == bytes32(0)) revert InvalidPassport();
        if (deadline <= block.timestamp) revert InvalidDeadline();
        _requireRole(keccak256("CUSTOMER_ROLE"), msg.sender);
        _requireRole(keccak256("PROVIDER_ROLE"), provider);
        _requireRole(keccak256("ARBITER_ROLE"), arbiter);

        id = ++orderCount;
        orders[id] = Order(msg.sender, deadline, Status.Funded, provider, 0, false, arbiter, amount, passportId, bytes32(0));
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit OrderFunded(id, msg.sender, provider, passportId, amount);
    }

    /// @notice Submits a hash of the service report before the delivery deadline.
    function deliver(uint256 id, bytes32 report) external whenNotPaused {
        Order storage order = _order(id);
        _expect(order, Status.Funded);
        if (msg.sender != order.provider) revert WrongActor();
        if (block.timestamp >= order.deliveryDeadline) revert DeadlinePassed();
        if (report == bytes32(0)) revert InvalidReport();

        order.status = Status.Delivered;
        order.serviceReport = report;
        order.reviewDeadline = uint64(block.timestamp) + REVIEW_WINDOW;
        emit WorkDelivered(id, report, order.reviewDeadline);
    }

    /// @notice Allows the customer to accept delivered work during the review window.
    function approve(uint256 id) external whenNotPaused {
        Order storage order = _order(id);
        _expect(order, Status.Delivered);
        if (msg.sender != order.customer) revert WrongActor();
        if (block.timestamp >= order.reviewDeadline) revert DeadlinePassed();
        _settle(id, order, true);
    }

    /// @notice Allows either party to refer delivered work to the assigned arbiter.
    function dispute(uint256 id) external whenNotPaused {
        Order storage order = _order(id);
        _expect(order, Status.Delivered);
        if (msg.sender != order.customer && msg.sender != order.provider) revert WrongActor();
        if (block.timestamp >= order.reviewDeadline) revert DeadlinePassed();
        order.status = Status.Disputed;
        emit DisputeOpened(id, msg.sender);
    }

    /// @notice Resolves a disputed delivery in favor of the customer or provider.
    function resolve(uint256 id, bool payProvider) external whenNotPaused {
        Order storage order = _order(id);
        _expect(order, Status.Disputed);
        if (msg.sender != order.arbiter) revert WrongActor();
        _settle(id, order, payProvider);
    }

    /// @notice Settles an undisputed order once its applicable deadline passes.
    function settleExpired(uint256 id) external whenNotPaused {
        Order storage order = _order(id);
        Status current = order.status;
        if (current == Status.Funded) {
            if (block.timestamp < order.deliveryDeadline) revert DeadlinePending();
        } else if (current == Status.Delivered) {
            if (block.timestamp < order.reviewDeadline) revert DeadlinePending();
        } else {
            revert InvalidState(current);
        }
        _settle(id, order, current == Status.Delivered);
    }

    /// @notice Withdraws the caller's credited tokens, including while new orders are paused.
    function withdraw() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        claimable[msg.sender] = 0;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawal(msg.sender, amount);
    }

    /// @notice Records a released order in the registry once, separately from payment.
    function syncReputation(uint256 id) external nonReentrant {
        Order storage order = _order(id);
        _expect(order, Status.Released);
        if (order.reputationRecorded) revert AlreadyRecorded();
        order.reputationRecorded = true;
        registry.recordCompletion(order.provider);
        emit ReputationRecorded(id, order.provider);
    }

    /// @notice Stops new orders and order-state transitions.
    function pause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _pause();
    }

    /// @notice Resumes new orders and order-state transitions.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice Returns an existing order.
    function getOrder(uint256 id) external view returns (Order memory) {
        return _order(id);
    }

    /// @notice Returns at most 25 records from a zero-based offset and the next offset.
    function listOrders(uint256 offset, uint256 limit) external view returns (Order[] memory page, uint256 next) {
        if (limit == 0 || limit > MAX_PAGE_SIZE || offset > orderCount) revert InvalidPage();
        uint256 remaining = orderCount - offset;
        uint256 size = limit < remaining ? limit : remaining;
        page = new Order[](size);
        for (uint256 index = 0; index < size; ++index) {
            page[index] = orders[offset + index + 1];
        }
        return (page, offset + size);
    }

    function _requireRole(bytes32 role, address account) private view {
        if (!registry.hasRole(role, account)) revert MissingRole(role, account);
    }

    function _order(uint256 id) private view returns (Order storage order) {
        order = orders[id];
        if (order.status == Status.Missing) revert UnknownOrder(id);
    }

    function _expect(Order storage order, Status required) private view {
        if (order.status != required) revert InvalidState(order.status);
    }

    function _settle(uint256 id, Order storage order, bool payProvider) private {
        Status status = payProvider ? Status.Released : Status.Refunded;
        address beneficiary = payProvider ? order.provider : order.customer;
        order.status = status;
        claimable[beneficiary] += order.amount;
        emit OrderSettled(id, beneficiary, status, order.amount);
    }
}
