# poidh for Smart Wallets

Non-custodial frontend that lets a smart contract wallet fund and manage a
poidh bounty on Base without changing poidh contracts. Built for
[poidh bounty #1608](https://poidh.xyz/base/bounty/1608).

## Why

PoidhV3 (`0x5555Fa783936C260f77385b4E153B9725feF1719` on Base) gates bounty
creation on `msg.sender == tx.origin`. A Safe or ERC-4337 account calling it
reverts with `ContractsCannotCreateBounties`. Claim NFTs
(`0x27E117Cc9A8DA363442e7Bd0618939E3EEEACF6A`) are escrowed by the protocol
and sent to the bounty issuer on acceptance via plain `transferFrom`
(no ERC-721 receiver hook needed).

## Architecture

The app inspects `eth_getCode(connectedAddress)` and picks a path:

1. **EIP-7702 delegated account or plain EOA** (code `0x` or `0xef0100…`):
   direct. `tx.origin == msg.sender` still holds for a delegated EOA, so the
   wallet creates, accepts and receives the NFT itself. No intermediary.
2. **Contract smart wallet** (Safe, ERC-4337 — any other bytecode):
   operator sleeve. The browser generates a fresh ephemeral EOA key locally.
   Your smart wallet funds it with exactly `reward + 0.002 ETH` refundable
   gas buffer in one transfer you approve. The operator is the on-chain
   issuer: it creates the bounty, accepts the winner (or submits/resolves
   the contributor vote, or cancels), then forwards the claim NFT to your
   smart wallet and sweeps leftover ETH back. Nothing is custodied by a
   server; there is no backend at all.

Draft flow: paste `https://poidh.xyz/d/<cid>`, the app resolves the draft
JSON from public IPFS gateways and pre-fills title/description/amount.

## Supported wallets

- Safe (injected / Safe App manifest included: `manifest.json`)
- ERC-4337 accounts exposed over EIP-1193 (e.g. Coinbase Smart Wallet)
- EIP-7702 delegated EOAs (direct path)
- Plain EOAs (direct path, for completeness)

## Intermediaries, permissions, relayers

- No relayer, no backend, no deployed adapter contract.
- The only intermediary is the ephemeral operator EOA in path 2, generated
  in your browser, funded only with reward + gas buffer, and swept at the
  end. Its key lives in `sessionStorage` for the tab session; the UI has an
  export button for backup while a bounty is open.

## Security assumptions and tradeoffs

- **Operator key = bounty control.** Anyone with the operator key can accept
  a claim, cancel, and take the NFT and any refund. It never holds more
  than one bounty's reward + buffer, but treat the tab/device accordingly
  and export a backup: lose the key with a bounty open and only the
  claimants/contributors can move it forward; the NFT and refunds would go
  to the lost operator.
- The bounty issuer on poidh.xyz will show as the operator address, not
  your smart wallet, in path 2. That is inherent to the `tx.origin` gate.
- Open bounties with external contributors still need the contributor vote;
  the operator submits/resolves, contributors vote with their own wallets.
- Gas buffer (0.002 ETH) is an estimate for Base; top up the operator if a
  step runs dry, sweep returns the rest.
- Verify contract addresses in `app.js` before funding real bounties.

## Run locally

```sh
npm install
npm run serve   # static app on http://localhost:3000
npm test        # local E2E lifecycle (ganache + replica contracts)
```

Deploy: any static host (GitHub Pages, Vercel, Netlify). No build step;
`app.js` loads ethers v6 from CDN.

## Evidence and limits

`npm test` runs the full lifecycle against real EVM bytecode on a local
ganache chain using `contracts/Replica.sol`, a minimal faithful replica of
the PoidhV3 rules this frontend depends on (EOA gate, escrow, NFT escrow,
2.5% fee, pull withdrawals, NFT to issuer). 11/11 checks pass; log in
`test/e2e-run.log`. This is **not** a Base mainnet fork and not proof
against the deployed PoidhV3 — no wallet, funds or mainnet transaction were
used in this build. Before submitting a claim, run one small live lifecycle
on Base and replace this section with the tx hashes.

## License

MIT
