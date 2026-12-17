// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice LOCAL TEST DOUBLES ONLY. Faithful minimal replica of the PoidhV3
/// rules that matter for this frontend: msg.sender == tx.origin gate on
/// create, escrow, claim NFT escrow, 2.5% fee, pull withdrawals, NFT to
/// issuer on accept. Not the deployed protocol; mainnet addresses are in app.js.

contract ClaimNFT {
    mapping(uint256 => address) public ownerOf;
    mapping(address => uint256) public balanceOf;
    address public minter;
    constructor() { minter = msg.sender; }
    function setMinter(address m) external { require(msg.sender == minter); minter = m; }
    function mint(address to, uint256 id) external {
        require(msg.sender == minter); ownerOf[id] = to; balanceOf[to]++;
    }
    function transferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from && (msg.sender == from), "not owner");
        ownerOf[id] = to; balanceOf[from]--; balanceOf[to]++;
    }
}

contract PoidhV3Replica {
    error ContractsCannotCreateBounties();
    error IssuerCannotClaim();
    struct Bounty { address issuer; uint256 amount; bool open; bool closed; }
    struct Claim { address issuer; bool accepted; }
    ClaimNFT public nft;
    uint256 public nextBounty = 1;
    uint256 public nextClaim = 1;
    mapping(uint256 => Bounty) public bounties;
    mapping(uint256 => Claim) public claims;
    mapping(address => uint256) public pendingWithdrawals;
    address public feeSink;
    event BountyCreated(uint256 indexed bountyId, address indexed issuer, uint256 amount);

    constructor(ClaimNFT _nft, address _feeSink) { nft = _nft; feeSink = _feeSink; }

    function _create(bool open) internal returns (uint256 id) {
        if (msg.sender != tx.origin) revert ContractsCannotCreateBounties();
        require(msg.value >= 0.001 ether, "min");
        id = nextBounty++;
        bounties[id] = Bounty(msg.sender, msg.value, open, false);
        emit BountyCreated(id, msg.sender, msg.value);
    }
    function createSoloBounty(string calldata, string calldata) external payable returns (uint256) { return _create(false); }
    function createOpenBounty(string calldata, string calldata) external payable returns (uint256) { return _create(true); }

    function createClaim(uint256 bountyId, string calldata, string calldata, string calldata) external returns (uint256 id) {
        Bounty storage b = bounties[bountyId];
        require(!b.closed, "closed");
        if (msg.sender == b.issuer) revert IssuerCannotClaim();
        id = nextClaim++;
        claims[id] = Claim(msg.sender, false);
        nft.mint(address(this), id); // escrowed until accept
    }

    function acceptClaim(uint256 bountyId, uint256 claimId) external {
        Bounty storage b = bounties[bountyId];
        require(msg.sender == b.issuer && !b.closed, "not issuer/open");
        b.closed = true;
        claims[claimId].accepted = true;
        uint256 fee = b.amount * 250 / 10000;
        pendingWithdrawals[claims[claimId].issuer] += b.amount - fee;
        pendingWithdrawals[feeSink] += fee;
        nft.transferFrom(address(this), b.issuer, claimId); // plain transferFrom, no receiver hook
    }

    function cancelSoloBounty(uint256 bountyId) external {
        Bounty storage b = bounties[bountyId];
        require(msg.sender == b.issuer && !b.closed && !b.open, "bad cancel");
        b.closed = true;
        pendingWithdrawals[b.issuer] += b.amount;
    }

    function withdraw() external {
        uint256 amt = pendingWithdrawals[msg.sender];
        require(amt > 0, "nothing");
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amt}("");
        require(ok, "send failed");
    }
    receive() external payable {}
}

/// @notice Minimal contract wallet standing in for Safe / ERC-4337 account:
/// holds ETH, owner executes calls, can receive ERC-721 via plain transferFrom.
contract SmartWalletDouble {
    address public owner;
    constructor(address _owner) { owner = _owner; }
    function execute(address to, uint256 value, bytes calldata data) external returns (bytes memory) {
        require(msg.sender == owner, "not owner");
        (bool ok, bytes memory r) = to.call{value: value}(data);
        require(ok, "exec failed");
        return r;
    }
    receive() external payable {}
}
