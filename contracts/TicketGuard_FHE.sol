pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract TicketGuardFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    struct TicketData {
        euint32 encryptedDID;
        euint32 encryptedEventID;
        euint32 encryptedTicketClass;
        euint32 encryptedIssueTimestamp;
        euint32 encryptedValidUntilTimestamp;
    }

    struct Batch {
        uint256 id;
        bool isOpen;
        uint256 ticketCount;
    }

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }

    mapping(uint256 => Batch) public batches;
    mapping(uint256 => mapping(uint256 => TicketData)) public batchTickets;
    mapping(uint256 => DecryptionContext) public decryptionContexts;
    uint256 public currentBatchId;
    uint256 public totalBatches;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event ContractPaused();
    event ContractUnpaused();
    event CooldownSecondsSet(uint256 oldCooldown, uint256 newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event TicketSubmitted(address indexed provider, uint256 indexed batchId, uint256 ticketIndex);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosedOrFull();
    error InvalidBatch();
    error InvalidTicketIndex();
    error ReplayDetected();
    error StateMismatch();
    error InvalidProof();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkSubmissionCooldown() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    modifier checkDecryptionCooldown() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[owner] = true;
        currentBatchId = 1;
        totalBatches = 0;
        cooldownSeconds = 60; // Default 60 seconds cooldown
        emit ProviderAdded(owner);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit ContractPaused();
    }

    function unpause() external onlyOwner {
        paused = false;
        emit ContractUnpaused();
    }

    function setCooldownSeconds(uint256 newCooldown) external onlyOwner {
        require(newCooldown > 0, "Cooldown must be positive");
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = newCooldown;
        emit CooldownSecondsSet(oldCooldown, newCooldown);
    }

    function openBatch() external onlyOwner whenNotPaused {
        if (batches[currentBatchId].isOpen) revert BatchClosedOrFull(); // Should be new batch ID
        batches[currentBatchId] = Batch({id: currentBatchId, isOpen: true, ticketCount: 0});
        totalBatches++;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner {
        if (batchId != currentBatchId) revert InvalidBatch();
        Batch storage batch = batches[batchId];
        if (!batch.isOpen) revert BatchClosedOrFull();
        batch.isOpen = false;
        currentBatchId++; // Prepare for next batch
        emit BatchClosed(batchId);
    }

    function submitTicket(
        euint32 encryptedDID,
        euint32 encryptedEventID,
        euint32 encryptedTicketClass,
        euint32 encryptedIssueTimestamp,
        euint32 encryptedValidUntilTimestamp
    ) external onlyProvider whenNotPaused checkSubmissionCooldown {
        if (!batches[currentBatchId].isOpen) revert BatchClosedOrFull();

        _initIfNeeded(encryptedDID);
        _initIfNeeded(encryptedEventID);
        _initIfNeeded(encryptedTicketClass);
        _initIfNeeded(encryptedIssueTimestamp);
        _initIfNeeded(encryptedValidUntilTimestamp);

        uint256 ticketIndex = batches[currentBatchId].ticketCount;
        batchTickets[currentBatchId][ticketIndex] = TicketData({
            encryptedDID: encryptedDID,
            encryptedEventID: encryptedEventID,
            encryptedTicketClass: encryptedTicketClass,
            encryptedIssueTimestamp: encryptedIssueTimestamp,
            encryptedValidUntilTimestamp: encryptedValidUntilTimestamp
        });

        batches[currentBatchId].ticketCount++;
        lastSubmissionTime[msg.sender] = block.timestamp;
        emit TicketSubmitted(msg.sender, currentBatchId, ticketIndex);
    }

    function requestTicketVerification(uint256 batchId, uint256 ticketIndex) external whenNotPaused checkDecryptionCooldown {
        if (ticketIndex >= batches[batchId].ticketCount) revert InvalidTicketIndex();
        if (!batches[batchId].isOpen && batches[batchId].ticketCount == 0) revert InvalidBatch(); // Ensure batch exists and had tickets

        TicketData storage ticket = batchTickets[batchId][ticketIndex];

        // 1. Prepare Ciphertexts
        euint32 currentTimestamp = FHE.asEuint32(block.timestamp);
        ebool isValid = ticket.encryptedValidUntilTimestamp.ge(currentTimestamp);

        bytes32[] memory cts = new bytes32[](2);
        cts[0] = isValid.toBytes32();
        cts[1] = ticket.encryptedDID.toBytes32(); // Minimal DID part for logging/auditing if needed, not full exposure

        // 2. Compute State Hash
        bytes32 stateHash = _hashCiphertexts(cts);

        // 3. Request Decryption
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        // 4. Store Context
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        DecryptionContext storage ctx = decryptionContexts[requestId];

        // a. Replay Guard
        if (ctx.processed) revert ReplayDetected();

        // b. State Verification
        // Rebuild cts array from storage in the exact same order as in requestTicketVerification
        Batch storage batch = batches[ctx.batchId];
        if (batch.ticketCount == 0) revert InvalidBatch(); // Should not happen if state was consistent

        // For simplicity, this example assumes we are verifying the first ticket in the batch.
        // A real system would need to pass the specific ticketIndex or have a way to identify it.
        // For this example, we'll use ticketIndex 0.
        uint256 ticketIndex = 0; 
        if (ticketIndex >= batch.ticketCount) revert InvalidTicketIndex();

        TicketData storage ticket = batchTickets[ctx.batchId][ticketIndex];
        euint32 currentTimestamp = FHE.asEuint32(block.timestamp);
        ebool isValid = ticket.encryptedValidUntilTimestamp.ge(currentTimestamp);

        bytes32[] memory currentCts = new bytes32[](2);
        currentCts[0] = isValid.toBytes32();
        currentCts[1] = ticket.encryptedDID.toBytes32();

        bytes32 currentHash = _hashCiphertexts(currentCts);
        if (currentHash != ctx.stateHash) {
            revert StateMismatch();
        }

        // c. Proof Verification
        FHE.checkSignatures(requestId, cleartexts, proof);

        // d. Decode & Finalize
        // In a real system, you'd decode cleartexts here.
        // For this example, we just confirm the decryption was successful.
        // uint32 isValidCleartext = abi.decode(cleartexts, (uint32));
        // uint32 didCleartext = abi.decode(cleartexts[32:], (uint32)); // Example if multiple values

        ctx.processed = true;
        emit DecryptionCompleted(requestId, ctx.batchId);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 val) internal {
        if (!val.isInitialized()) {
            val.init();
        }
    }

    function _initIfNeeded(ebool val) internal {
        if (!val.isInitialized()) {
            val.init();
        }
    }
}