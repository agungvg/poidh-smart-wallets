import { ethers } from "https://cdn.jsdelivr.net/npm/ethers@6.13.4/+esm";

// Base mainnet deployments (verified in scout sources, 2026-12-17)
export const POIDH = "0x5555Fa783936C260f77385b4E153B9725feF1719";
export const CLAIM_NFT = "0x27E117Cc9A8DA363442e7Bd0618939E3EEEACF6A";
export const BASE_CHAIN_ID = 8453n;
const GAS_BUFFER = ethers.parseEther("0.002"); // refundable, swept back

const POIDH_ABI = [
  "function createSoloBounty(string,string) payable",
  "function createOpenBounty(string,string) payable",
  "function acceptClaim(uint256,uint256)",
  "function submitClaimForVote(uint256,uint256)",
  "function resolveVote(uint256)",
  "function cancelSoloBounty(uint256)",
  "function cancelOpenBounty(uint256)",
  "function pendingWithdrawals(address) view returns (uint256)",
  "function withdraw()",
  "event BountyCreated(uint256 indexed bountyId, address indexed issuer, uint256 amount)",
];
const NFT_ABI = [
  "function ownerOf(uint256) view returns (address)",
  "function balanceOf(address) view returns (uint256)",
  "function transferFrom(address,address,uint256)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
];

const $ = (id) => document.getElementById(id);
const log = (m) => { $("log").textContent += "\n" + m; };
let provider, signer, account, mode; // mode: "direct" (EOA/7702) | "operator" (Safe/4337)

export function classifyCode(code) {
  if (!code || code === "0x") return "direct";            // plain EOA
  if (code.toLowerCase().startsWith("0xef0100")) return "direct"; // EIP-7702 delegation: tx.origin == msg.sender still holds
  return "operator";                                       // Safe / ERC-4337 contract wallet
}

async function connect() {
  if (!window.ethereum) throw new Error("No injected wallet. Open inside Safe / Coinbase Smart Wallet / MetaMask.");
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("wallet_switchEthereumChain", [{ chainId: "0x2105" }]).catch(() => {});
  signer = await provider.getSigner();
  account = await signer.getAddress();
  const net = await provider.getNetwork();
  if (net.chainId !== BASE_CHAIN_ID) throw new Error("Switch to Base (8453).");
  mode = classifyCode(await provider.getCode(account));
  $("wallet").textContent = `${account} — ${mode === "direct" ? "EOA / EIP-7702 (direct)" : "contract smart wallet (operator sleeve)"}`;
  log("Connected " + account + " mode=" + mode);
}

function operatorWallet() {
  let pk = sessionStorage.getItem("poidh-operator-pk");
  if (!pk) { pk = ethers.Wallet.createRandom().privateKey; sessionStorage.setItem("poidh-operator-pk", pk); }
  return new ethers.Wallet(pk, provider);
}

async function actor() { // signer that PoidhV3 will accept as issuer
  return mode === "direct" ? signer : operatorWallet();
}

async function loadDraft() {
  const url = $("draft").value.trim();
  const cid = url.split("/d/")[1]?.split(/[/?#]/)[0];
  if (!cid) throw new Error("Paste a poidh.xyz/d/<cid> draft URL.");
  for (const gw of ["https://ipfs.io/ipfs/", "https://dweb.link/ipfs/", "https://gateway.pinata.cloud/ipfs/"]) {
    try {
      const r = await fetch(gw + cid); if (!r.ok) continue;
      const j = await r.json();
      $("title").value = j.title || j.name || "";
      $("desc").value = j.description || "";
      if (j.amount) $("amount").value = ethers.formatEther(BigInt(j.amount));
      log("Draft loaded from " + gw); return;
    } catch {}
  }
  throw new Error("Draft fetch failed on all IPFS gateways. Fill title/description manually.");
}

async function create() {
  const amount = ethers.parseEther($("amount").value);
  const title = $("title").value.trim(), desc = $("desc").value.trim();
  if (!title || !desc) throw new Error("Title and description required.");
  const fn = $("kind").value === "open" ? "createOpenBounty" : "createSoloBounty";
  if (mode === "operator") {
    const op = operatorWallet();
    const need = amount + GAS_BUFFER;
    if ((await provider.getBalance(op.address)) < need) {
      log(`Funding operator ${op.address} with ${ethers.formatEther(need)} ETH (reward + refundable gas buffer)…`);
      await (await signer.sendTransaction({ to: op.address, value: need })).wait();
    }
  }
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, await actor());
  const tx = await poidh[fn](title, desc, { value: amount });
  log("Create tx " + tx.hash);
  const rc = await tx.wait();
  for (const l of rc.logs) {
    try { const p = poidh.interface.parseLog(l); if (p?.name === "BountyCreated") $("bountyId").value = p.args.bountyId; } catch {}
  }
  log("Bounty created. On-chain ID: " + ($("bountyId").value || "(read it from the tx logs / poidh.xyz)"));
}

async function deliverNftAndSweep(claimId) {
  if (mode === "direct") { log("NFT already in your wallet (direct mode)."); return; }
  const op = operatorWallet();
  const nft = new ethers.Contract(CLAIM_NFT, NFT_ABI, op);
  // Claim NFT tokenId equals claimId in PoidhV3 escrow; fall back to enumeration.
  let tokenId = BigInt(claimId);
  if ((await nft.ownerOf(tokenId).catch(() => null))?.toLowerCase() !== op.address.toLowerCase()) {
    tokenId = await nft.tokenOfOwnerByIndex(op.address, 0);
  }
  await (await nft.transferFrom(op.address, account, tokenId)).wait();
  log(`Claim NFT #${tokenId} delivered to smart wallet ${account}`);
  await sweep();
}

async function sweep() {
  if (mode === "direct") return;
  const op = operatorWallet();
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, op);
  if ((await poidh.pendingWithdrawals(op.address)) > 0n) await (await poidh.withdraw()).wait();
  const bal = await provider.getBalance(op.address);
  const fee = 21000n * (await provider.getFeeData()).gasPrice;
  if (bal > fee) await (await op.sendTransaction({ to: account, value: bal - fee })).wait();
  log("Operator swept back to smart wallet.");
}

const wrap = (f) => async () => { try { await f(); } catch (e) { log("ERROR: " + (e.shortMessage || e.message)); } };
$("connect").onclick = wrap(connect);
$("loadDraft").onclick = wrap(loadDraft);
$("create").onclick = wrap(create);
$("accept").onclick = wrap(async () => {
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, await actor());
  await (await poidh.acceptClaim($("bountyId").value, $("claimId").value)).wait();
  log("Winner confirmed."); await deliverNftAndSweep($("claimId").value);
});
$("vote").onclick = wrap(async () => {
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, await actor());
  await (await poidh.submitClaimForVote($("bountyId").value, $("claimId").value)).wait();
  log("Claim submitted for contributor vote (2 days).");
});
$("resolve").onclick = wrap(async () => {
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, await actor());
  await (await poidh.resolveVote($("bountyId").value)).wait();
  log("Vote resolved."); await deliverNftAndSweep($("claimId").value);
});
$("cancel").onclick = wrap(async () => {
  const poidh = new ethers.Contract(POIDH, POIDH_ABI, await actor());
  const fn = $("kind").value === "open" ? "cancelOpenBounty" : "cancelSoloBounty";
  await (await poidh[fn]($("bountyId").value)).wait();
  log("Cancelled."); await sweep();
});
$("sweep").onclick = wrap(sweep);
$("exportOp").onclick = () => {
  const pk = sessionStorage.getItem("poidh-operator-pk");
  log(pk ? "Operator key (keep secret, anyone with it controls the open bounty): " + pk : "No operator yet.");
};
