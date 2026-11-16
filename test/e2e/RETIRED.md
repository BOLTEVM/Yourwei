# Retired e2e tests

Tests deleted because they asserted harness-only fake behaviour that contradicts the
product (2026-11-09). The real behaviour is covered where noted; `tier7_real` runs
against the real packages and a real chain (`bun run test:real`).

| Test id | Why retired | Real behaviour now covered by |
|---|---|---|
| T1-F20-01 | Asserted the harness's fixed rate BOLT = $2.50; the product has no built-in rates (PriceOracle reads a live Chainlink feed). | tier7 `crypto purchase > quote -> checkout/crypto -> ...` (wei from the on-chain feed) |
| T1-F20-02 | Fixed rate QUAI = $0.85. | same as above |
| T1-F20-03 | Fixed rate BTC = $65,000 (no BTC/Lightning rail exists). | same as above |
| T1-F20-04 | Fixed rate SOL = $180 (no Solana rail exists). | same as above |
| T1-F21-01 | 15-minute validity of a fake fixed-rate quote. | tier7 `crypto purchase > a payment mined after the quote expired is rejected` |
| T2-B20-04 | Case-insensitive ticker lookup in the fake rate table; the product quotes by chain id, not ticker. | tier7 `crypto purchase > quote -> ...`; T1-F21-05 (no feed for chain) |
| T2-B20-05 | "Unsupported token" from the fake rate table. | T1-F21-05 (repointed: ChainlinkFeedOracle refuses a chain with no feed) |
| T2-B21-05 | Expiry of a fake fixed-rate quote. | tier7 `crypto purchase > a payment mined after the quote expired is rejected` |
| T2-B23-04 | Float dollars ($12.3456) rounded inside the QR signature; the product signs integer cents and refuses fractions. | T2-B23-01..03, T1-F23-* (repointed to the real TraditionalRail) |
| P05-01 | Fixed BOLT rate + float-percentage slippage. | tier7 `crypto purchase > ...underpaid...`; T1-F21-02..04 (repointed, bigint wei) |
| P19 | Escrow amount derived from the fixed BOLT rate on the harness escrow copy. | tier7 `crypto purchase > quote -> checkout/crypto -> ... merchant +amount` (real YourweiEscrow on anvil) |
| P39 | Discounted quote at the fixed BOLT rate ($85 / $2.50 = 34). | tier7 `crypto purchase > quote -> ...` |
| S01 Step 2 (quote assertion only) | "$185 -> 74 BOLT" at the fixed rate; the rest of the step (inventory, shipping, FSM) is kept. | tier7 `crypto purchase > quote -> ...` |

Repointed at the real package instead of deleted (same ids, real assertions):
T1-F21-02..05, T1-F22-01/02/05, T1-F23-01..05, T2-B20-01..03, T2-B21-01..04,
T2-B22-01..03, T2-B23-01/02/03/05, P21, P34, S02 Step 3, S05 Steps 2-3, ADV-02.
The Stripe ones now sign with Stripe's real scheme (`t=<unix>,v1=HMAC(secret, "<t>.<payload>")`);
the old `v1=hmac(payload)` header is asserted to be rejected (T2-B22-02).

Removed from the harness: `CryptoRail` and `TraditionalRail`.

Not retired: the escrow and registry models (`YourweiEscrowModel`,
`YourweiStoreRegistryModel`) already enforce buyer/oracle-only release and
merchant-or-signature registration (see tier5 `contract_mirror_auth`), so no
remaining test asserts release-by-anyone or unauthenticated registration. The
real contracts are exercised on anvil in tier7 (`store registry`, `crypto purchase`).
