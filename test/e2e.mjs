// Local E2E: real EVM bytecode (ganache), replica of PoidhV3's EOA gate.
// Proves the operator-sleeve lifecycle end to end. NOT a mainnet fork and
// NOT proof against deployed PoidhV3; see README "Evidence and limits".
import { readFileSync } from "node:fs";
import solc from "solc";
import Ganache from "ganache";
import { ethers } from "ethers";

const src = readFileSync(new URL("../contracts/Replica.sol", import.meta.url), "utf8");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "Replica.sol": { content: src } },
  settings: { evmVersion: "shanghai", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
if (out.errors?.some((e) => e.severity === "error")) throw new Error(JSON.stringify(out.errors, null, 2));
const C = out.contracts["Replica.sol"];

const server = Ganache.server({ logging: { quiet: true } });
await server.listen(0);
const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${server.address().port}`);
const [owner, claimant, feeSink] = await Promise.all([0, 1, 2].map((i) => provider.getSigner(i)));
const deploy = async (name, signer, args = []) => {
  const f = new ethers.ContractFactory(C[name].abi, C[name].evm.bytecode.object, signer);
  const c = await f.deploy(...args); await c.waitForDeployment(); return c;
};

const nft = await deploy("ClaimNFT", owner);
const poidh = await deploy("PoidhV3Replica", owner, [await nft.getAddress(), await feeSink.getAddress()]);
await (await nft.setMinter(await poidh.getAddress())).wait();
const smartWallet = await deploy("SmartWalletDouble", owner, [await owner.getAddress()]);
const swAddr = await smartWallet.getAddress();
await (await owner.sendTransaction({ to: swAddr, value: ethers.parseEther("1") })).wait();

let step = 0;
const ok = (cond, msg) => { if (!cond) throw new Error("FAIL: " + msg); console.log(`PASS ${++step}. ${msg}`); };

// 1. Direct smart-wallet create must revert (the whole problem).
const createData = poidh.interface.encodeFunctionData("createSoloBounty", ["t", "d"]);
let reverted = false;
try { await (await smartWallet.execute(await poidh.getAddress(), ethers.parseEther("0.1"), createData)).wait(); }
catch { reverted = true; }
ok(reverted, "contract smart wallet direct createSoloBounty reverts (msg.sender != tx.origin)");

// 2. Smart wallet funds a fresh ephemeral operator: reward + gas buffer.
const operatorRaw = ethers.Wallet.createRandom().connect(provider);
const operator = new ethers.NonceManager(operatorRaw);
operator.address = operatorRaw.address;
const reward = ethers.parseEther("0.1"), buffer = ethers.parseEther("0.01");
await (await smartWallet.execute(operator.address, reward + buffer, "0x")).wait();
ok((await provider.getBalance(operator.address)) === reward + buffer, "operator funded exactly reward + buffer from smart wallet");

// 3. Operator creates the bounty (issuer = operator).
const poidhOp = poidh.connect(operator);
const rc = await (await poidhOp.createSoloBounty("Visualize the global Base economy", "proof pls", { value: reward })).wait();
const bountyId = poidh.interface.parseLog(rc.logs[0]).args.bountyId;
ok(bountyId === 1n, "bounty created by operator, id=1");

// 4. Claimant claims; NFT escrowed in protocol.
await (await poidh.connect(claimant).createClaim(bountyId, "done", "here", "ipfs://proof")).wait();
ok((await nft.ownerOf(1)) === (await poidh.getAddress()), "claim NFT escrowed in protocol");

// 5. Operator confirms winner: payout credited minus 2.5%, NFT to operator.
await (await poidhOp.acceptClaim(bountyId, 1)).wait();
ok((await nft.ownerOf(1)) === operator.address, "acceptClaim sends NFT to issuer (operator)");
const expected = reward - (reward * 250n) / 10000n;
ok((await poidh.pendingWithdrawals(await claimant.getAddress())) === expected, "claimant credited reward - 2.5% fee");

// 6. Operator forwards NFT to the smart wallet (plain transferFrom).
await (await nft.connect(operator).transferFrom(operator.address, swAddr, 1)).wait();
ok((await nft.ownerOf(1)) === swAddr, "winning NFT delivered to smart wallet");
ok((await nft.balanceOf(swAddr)) === 1n, "smart wallet NFT balance = 1");

// 7. Claimant withdraws; operator sweeps residual ETH back.
const before = await provider.getBalance(await claimant.getAddress());
await (await poidh.connect(claimant).withdraw()).wait();
ok((await poidh.pendingWithdrawals(await claimant.getAddress())) === 0n && (await provider.getBalance(await claimant.getAddress())) > before - ethers.parseEther("0.01"), "claimant pull-withdrawal works");
const opBal = await provider.getBalance(operator.address);
const gasPrice = (await provider.getFeeData()).gasPrice;
const fee = 50000n * gasPrice;
const sweepTx = await operator.sendTransaction({ to: swAddr, value: opBal - fee, gasPrice, gasLimit: 50000, type: 0 });
const sweepRc = await sweepTx.wait();
const dust = BigInt(await provider.send("eth_getBalance", [operator.address, "latest"]));
ok(dust < ethers.parseEther("0.001"), "operator swept to dust, residual back in smart wallet");

// 8. Cancel path: second bounty cancelled, refund swept.
await (await smartWallet.execute(operator.address, reward + buffer, "0x")).wait();
await (await poidhOp.createSoloBounty("t2", "d2", { value: reward })).wait();
await (await poidhOp.cancelSoloBounty(2)).wait();
await (await poidhOp.withdraw()).wait();
ok((await provider.getBalance(operator.address)) > reward, "cancel refunds reward to operator for sweep");

console.log(`\nE2E OK: ${step}/${step} checks passed (local ganache, replica contracts)`);
await server.close();
