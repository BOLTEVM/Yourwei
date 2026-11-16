// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

import "./utils/ReentrancyGuard.sol";
import "./utils/IERC20.sol";
import "./utils/SafeERC20.sol";

/**
 * @title YourweiEscrow
 * @notice Sovereign non-custodial milestone and delivery escrow with strict 0% protocol fee extraction.
 */
contract YourweiEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum EscrowState {
        PENDING,
        FUNDED,
        RELEASED,
        REFUNDED,
        DISPUTED
    }

    struct Escrow {
        bytes32 escrowId;
        string orderId;
        address merchant;
        address buyer;
        address token; // address(0) for native BOLT/ETH
        uint256 amount;
        bool carrierOracleRequired;
        uint256 createdAt;
        uint256 timeoutSeconds;
        EscrowState state;
    }

    // STRICT ZERO PLATFORM FEE GUARANTEE (0 BPS = 0.00%)
    uint256 public constant PROTOCOL_FEE_BPS = 0;

    // Mapping from escrowId to Escrow struct
    mapping(bytes32 => Escrow) private _escrows;

    /// @notice Address allowed to release oracle-gated escrows on proof of carrier delivery.
    address public immutable deliveryOracle;

    // Events
    event EscrowCreated(
        bytes32 indexed escrowId,
        string orderId,
        address indexed merchant,
        address indexed buyer,
        address token,
        uint256 amount,
        bool carrierOracleRequired,
        uint256 timeoutSeconds
    );
    event EscrowReleased(bytes32 indexed escrowId, address indexed merchant, uint256 payoutAmount, uint256 feeDeducted);
    event EscrowRefunded(bytes32 indexed escrowId, address indexed buyer, uint256 refundAmount);
    event EscrowDisputed(bytes32 indexed escrowId, address indexed disputant, string reason);

    // Errors
    error EscrowAlreadyExists(bytes32 escrowId);
    error EscrowNotFound(bytes32 escrowId);
    error InvalidEscrowState(bytes32 escrowId, EscrowState state);
    error InvalidEscrowAmount();
    error ValueMismatch(uint256 expected, uint256 actual);
    error UnauthorizedCaller(address caller);
    error CarrierProofRequired();
    error TimeoutNotReached(uint256 current, uint256 deadline);
    error TransferFailed();
    error ZeroOracle();

    constructor(address deliveryOracle_) {
        if (deliveryOracle_ == address(0)) revert ZeroOracle();
        deliveryOracle = deliveryOracle_;
    }

    /**
     * @notice Creates and funds a new non-custodial escrow deposit.
     * @param escrowId Unique bytes32 identifier.
     * @param orderId Associated order ID.
     * @param merchant Merchant destination address.
     * @param buyer Buyer depositor address.
     * @param token Payment token address (address(0) for native BOLT/ETH).
     * @param amount Deposit amount.
     * @param carrierOracleRequired Whether release requires carrier proof or direct buyer confirmation.
     * @param timeoutSeconds Buyer dispute/refund timeout duration in seconds.
     */
    function createEscrow(
        bytes32 escrowId,
        string calldata orderId,
        address merchant,
        address buyer,
        address token,
        uint256 amount,
        bool carrierOracleRequired,
        uint256 timeoutSeconds
    ) external payable nonReentrant returns (Escrow memory) {
        if (amount == 0) revert InvalidEscrowAmount();
        if (_escrows[escrowId].createdAt != 0) revert EscrowAlreadyExists(escrowId);

        if (token == address(0)) {
            if (msg.value != amount) revert ValueMismatch(amount, msg.value);
        } else {
            if (msg.value != 0) revert ValueMismatch(0, msg.value);
            IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        }

        Escrow memory record = Escrow({
            escrowId: escrowId,
            orderId: orderId,
            merchant: merchant,
            buyer: buyer,
            token: token,
            amount: amount,
            carrierOracleRequired: carrierOracleRequired,
            createdAt: block.timestamp,
            timeoutSeconds: timeoutSeconds,
            state: EscrowState.FUNDED
        });

        _escrows[escrowId] = record;

        emit EscrowCreated(
            escrowId,
            orderId,
            merchant,
            buyer,
            token,
            amount,
            carrierOracleRequired,
            timeoutSeconds
        );

        return record;
    }

    /**
     * @notice Releases escrowed funds to the merchant upon confirmed delivery or direct buyer confirmation.
     * @dev Zero protocol fee is deducted: merchant receives exactly 100% of escrowed deposit.
     * @param escrowId Unique identifier of escrow.
     * @param carrierDeliveryProof Carrier tracking confirmation or delivery proof string.
     */
    function releaseEscrowOnDelivery(
        bytes32 escrowId,
        string calldata carrierDeliveryProof
    ) external nonReentrant returns (uint256 payoutAmount, uint256 feeDeducted) {
        Escrow storage record = _escrows[escrowId];
        if (record.createdAt == 0) revert EscrowNotFound(escrowId);
        if (record.state != EscrowState.FUNDED) revert InvalidEscrowState(escrowId, record.state);

        // Only the buyer (confirming receipt) may release, or - for oracle-gated
        // escrows - the delivery oracle presenting a non-empty carrier proof.
        // Anyone else, including the merchant, is refused.
        if (msg.sender != record.buyer) {
            if (!record.carrierOracleRequired || msg.sender != deliveryOracle) {
                revert UnauthorizedCaller(msg.sender);
            }
            if (bytes(carrierDeliveryProof).length == 0) revert CarrierProofRequired();
        }

        // Checks-Effects-Interactions: Transition state before transfer
        record.state = EscrowState.RELEASED;

        // Invariant: PROTOCOL_FEE_BPS == 0 -> feeDeducted is strictly 0
        feeDeducted = (record.amount * PROTOCOL_FEE_BPS) / 10000;
        payoutAmount = record.amount - feeDeducted;

        // Transfer 100% of escrow amount to merchant
        if (record.token == address(0)) {
            (bool success, ) = record.merchant.call{value: payoutAmount}("");
            if (!success) revert TransferFailed();
        } else {
            IERC20(record.token).safeTransfer(record.merchant, payoutAmount);
        }

        emit EscrowReleased(escrowId, record.merchant, payoutAmount, feeDeducted);
        return (payoutAmount, feeDeducted);
    }

    /**
     * @notice Allows buyer to claim 100% refund if delivery timeout has elapsed without fulfillment.
     * @param escrowId Unique identifier of escrow.
     */
    function claimTimeoutRefund(bytes32 escrowId) external nonReentrant returns (uint256 refundAmount) {
        Escrow storage record = _escrows[escrowId];
        if (record.createdAt == 0) revert EscrowNotFound(escrowId);
        if (record.state != EscrowState.FUNDED) revert InvalidEscrowState(escrowId, record.state);
        if (msg.sender != record.buyer) revert UnauthorizedCaller(msg.sender);

        uint256 deadline = record.createdAt + record.timeoutSeconds;
        if (block.timestamp < deadline) {
            revert TimeoutNotReached(block.timestamp, deadline);
        }

        // State transition before payout
        record.state = EscrowState.REFUNDED;
        refundAmount = record.amount;

        // Refund 100% of escrow to buyer
        if (record.token == address(0)) {
            (bool success, ) = record.buyer.call{value: refundAmount}("");
            if (!success) revert TransferFailed();
        } else {
            IERC20(record.token).safeTransfer(record.buyer, refundAmount);
        }

        emit EscrowRefunded(escrowId, record.buyer, refundAmount);
        return refundAmount;
    }

    /**
     * @notice View function to retrieve complete escrow metadata.
     */
    function getEscrow(bytes32 escrowId) external view returns (Escrow memory) {
        return _escrows[escrowId];
    }
}
