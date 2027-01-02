<div class="memo" markdown>

## 00. Investor memo at a glance

**H86v2 is a 414-byte erasure-coded block with a repair certificate a client can verify without running the decoder.** It is a small, technically audited (AUDIT.md), deliberately non-novel component for verifiable outsourced repair — not a storage system, not a filesystem, and not a new coding theory.

**Problem.** Cloud and edge storage already use erasure coding to survive node loss cheaper than replication. But when a shard or block is missing, the repair is often performed by a trusted component inside the storage system, or by a helper whose correctness the client must assume. A repair provider can be buggy, compromised, or simply unauthorized. The client then has no cheap way to check the repaired block without running the full decoder or trusting the helper. That is the gap H86v2 targets.

**Solution.** A 364-byte payload is split into two systematic Reed–Solomon(186,182) codewords over GF(256), four parity bytes per half. The block is 414 bytes: 8-byte header, 364-byte payload, 8 parity bytes, 2-byte fingerprint, 32-byte anchor. The code has minimum distance 5 and corrects **2 byte errors per half** (4 total only when 2+2). A repair returns a 10-byte certificate (or a 4-byte compact receipt). The verifier applies the certificate, recomputes the syndromes, checks the claimed payload, and checks the HMAC-SHA256 or SHA-256 anchor. It never runs the decoder. A v4 block adds a 24-byte header with key version, epoch, nonce, layout, and tenant context, so replay, forward-dated blocks, newer key versions, and cross-tenant blocks are rejected before repair or certification.

**Proof.** Lean 4.36.0 with core Lean only type-checks two theorems: Theorem 1, a code with minimum distance 5 has at most one codeword within distance 2 of a received word; Theorem 2, an accepted claim equals the authenticated original payload, conditional on an explicit tag-collision-resistance assumption. The combined corollary is that an accepted repair is both the unique nearby codeword and the authenticated original. An independent three-expert panel (coding theory, cryptography, Lean) found the cryptography model unsound in its first form; the axiom was split, replay/stale scope and key lifecycle were made explicit, and the model was reissued. `make formal` currently reports 0 errors, 0 warnings.

**Measured.** Fresh `make test` passes end to end. Two errors anywhere: 100%. Two errors in each half (four total): 20,000/20,000. Three errors in one half: 20,000/20,000 via the anchor-assisted deep path, about 8.97 ms per block; four errors in one half: 0/2,000, correctly refused, because four errors need eight syndromes per half and the block has four. Five erasures in one half: 10,000/10,000; seven erasures: 20/20. The 4-byte compact receipt: 100,000/100,000 round-trips, 0/3,200,000 single-bit mutations accepted, 0/100,000 wrong-key, wrong-version, or beyond-radius acceptances. HelixGuard, the product CLI and independent verifier: 20/20 checks. The capability frontier: 12/12 hard invariants, 0 silent wrong repairs across 32,000+ trials. A 100,000-trial property fuzz on the current tree reports 0 violations; the documented audit includes a fixed-seed 5,000,000-trial fuzz with 0 violations and 1,000,000 ASan/UBSan trials with 0 violations. The fresh exhaustive single-byte sweep is 211,140 cases with 0 bad outcomes.

**Market and business.** Adjacent markets are large: cloud storage was estimated at $150.28B in 2026 and $327.81B by 2030 (21.5% CAGR); decentralized storage at $937M in 2026 and $4.82B by 2035 (19.97%), or $3.51B and $8.81B by 2030 (25.9%) depending on the source; data recovery services at $6.04B in 2026 and $10.3B by 2030 (14.3%). Erasure-coding vendor reports vary by 5–30× depending on scope, so this report does not use a single point estimate. The beachhead is not whole-storage cloud; it is the verifiable/blind repair layer inside existing systems. A bottom-up planning worksheet — not a forecast — gives a $10M serviceable market at 2,000 deployments × $5,000/year, with 1% equal to $100k ARR. The proposed ask is a **$1.5M seed**, 45% engineering/product, 25% audit/independent review, 20% design partners/pilots, and 10% distribution/operations. Milestones: clean release and external audit; Layer B encrypted/blind repair; container and repair orchestration; three design partners and one paid pilot. **Team: founders Robert Garrison and Chad Coulter.**

**What would make this investable.** A named, paid use case where the repairer must be untrusted and the client must verify cheaply; a measured scale curve from kilobytes to terabytes; an independent audit; a clean tagged release; closed freshness, key lifecycle, and confidentiality; and one repeat customer use case. Without those, this is a high-quality open-source component and a credible technical foundation, not yet a company.

</div>

<div class="page-break"></div>

## 1. Executive summary

H86v2 is a small, self-contained implementation of a specific property: a corrupted Reed–Solomon block can be repaired by someone else, and the client can decide whether to trust the result without running the decoder. The property is elementary coding theory plus a cryptographic anchor. The implementation, the measurement discipline, and the refusal guarantee are the contribution.

The block carries a 364-byte payload. It is split into two 182-byte halves, each protected by four GF(256) parity bytes. The split is forced: GF(256) Reed–Solomon codes have length at most 255, so a single [372,364] code cannot exist over this alphabet. Two [186,182] codewords are the smallest clean structure that gives two parity bytes per 91-byte data segment and keeps the block at 414 bytes. Each half has minimum distance 5 and therefore corrects 2 errors. The guarantee is not "4 errors anywhere." It is 2 errors per half; 4 total only when they are 2+2. Three errors in one half are beyond the algebraic radius. The deep path can sometimes repair them by hypothesizing locations and using the anchor to discriminate, and it does so in 20,000/20,000 keyed trials here at about 9 ms per block. Four errors in one half are information-theoretically impossible with four parity bytes; the implementation refuses rather than miscorrect.

That distinction is the heart of the product. A verifier must be able to say "this repair is the unique codeword within distance 2" or "this repair is the authenticated original," and must be able to refuse everything else. The certificate makes the first check cheap: apply the claimed positions and magnitudes, recompute four syndromes per half, require zero, compare the claimed payload, and check the anchor. The anchor closes the gap beyond radius 2. The Lean model separates the two claims: uniqueness from the minimum-distance metric, and authenticity from a tag-collision-resistance assumption.

The project is honest about its prior art. Verifiable rebuilding by an untrusted party is described in a patent family with priority back to 2015, and Komodo, a Rust library published in JOSS in 2026, proves Reed–Solomon shard validity before decoding. H86v2 is not the first proposal of a trust boundary. It is a small, auditable implementation and test of the property for one 364-byte block, with a measured capability frontier, a compact receipt at the information-theoretic minimum, a v4 context-binding format, and a product CLI with fail-closed negative controls. The README says this plainly: "What is actually novel here: nothing." That sentence is a feature of the report, not a hedge.

The working tree is further along than the README's main text. Layer A — context, epoch, key version, and tenant binding — is implemented as v4 and tested: replay of an old epoch is rejected, a forward-dated block is rejected, a newer key version is rejected, a cross-tenant block is rejected, repair within the freshness window succeeds, a stale corrupt block is rejected rather than repaired, and the certificate path inherits the same gates. A 3,000-repair / 5,551-reject / 2,919-stale-reject fuzz run reports zero failures. Layer B — AEAD encryption and blind repair, where the repairer never sees plaintext — is not implemented. There is no encryption in the tree. The block is plaintext. The report treats that as the central next step, not as a completed claim.

The product surface is narrow on purpose. HelixGuard seals a payload into a 414-byte block, repairs a corrupted block, and emits a 4-byte receipt; a separate verifier checks the receipt against the corrupt block and the claimed payload without running the decoder. Its 20/20 acceptance test covers clean verify, one-error repair, wrong payload, tampered receipt, missing receipt, tampered repaired block, beyond-radius refusal, 4-byte burst repair, and both interleaved and split layouts. The core conformance suite is 24 checks; the built-in HelixGuard selftest is 62 cases. These are synthetic, local results. They do not establish long-term durability, real channel performance, or production safety.

The investment case is a component and workflow case, not a "we invented erasure coding" case. The defensible claim is that H86v2 makes a small block's repair auditable, refuses beyond its frontier, and provides a measured path from a library to a system: v4 context binding is done; encrypted blind repair, object container, and orchestration are the next layers. If a buyer needs a repair party that cannot read the data and a client that can verify the result without trusting the repairer, the combination of AEAD blind repair, v4 freshness/tenant binding, and a small certificate is a coherent wedge. If a buyer needs a general object store, H86v2 is a component, not the product.

<div class="chart">
  <div class="chart-title">What is guaranteed, what is measured, and what is refused</div>
  <table class="chart-table">
    <tr><th>2 errors anywhere</th><td><div class="bar" style="width:100%">100% recovered, 0 silent wrong</div></td></tr>
    <tr><th>2+2 (four total)</th><td><div class="bar" style="width:100%">20,000/20,000 exact</div></td></tr>
    <tr><th>3 in one half (deep, keyed)</th><td><div class="bar" style="width:88%">20,000/20,000, ~9 ms/block (empirical)</div></td></tr>
    <tr><th>4 in one half</th><td><div class="bar" style="width:4%">0/2,000, correctly refused (rate wall)</div></td></tr>
    <tr><th>5 erasures, one half</th><td><div class="bar" style="width:100%">10,000/10,000 exact</div></td></tr>
    <tr><th>7 erasures, one half</th><td><div class="bar" style="width:72%">20/20 exact at 0.40 s</div></td></tr>
  </table>
  <div class="chart-note">Algebraic guarantee: 2 per half. Empirical anchor-assisted repair: 3 in one half. Refusal: 4 in one half and beyond. The 3-in-one-half number is not a production guarantee and should not be sold as one.</div>
</div>

## 2. The product: a block, a certificate, and a verifier

H86v2 is a library and a CLI, not a server. The core API exposes encode, verify, repair, certificate checking, compact receipts, deep repair, erasure recovery, and a v4 freshness/context path. The CLI exposes the same operations with explicit exit codes. HelixGuard is a product-shaped CLI that seals a payload, repairs a block, and emits a 4-byte receipt; its verifier never invokes the decoder.

### 2.1 The on-disk block

The classic block is 414 bytes:

| Offset | Size | Contents | Role |
|---:|---:|---|---|
| 0–7 | 8 | Magic, version, key-mode bit, fingerprint, reserved/derived metadata | Format and layout |
| 8–371 | 364 | Payload | Data |
| 372–379 | 8 | Reed–Solomon parity, 4 bytes per half | Correction |
| 380–381 | 2 | Z/231 polynomial fingerprint | Diagnostic/filter, not a locator |
| 382–413 | 32 | HMAC-SHA256 (keyed) or SHA-256 (unkeyed) over the first 382 bytes | Authenticity/consistency |

Overhead is 50 bytes, or **13.7%** of the 364-byte payload. The correction layer alone is 8 bytes, or **2.2%**. The rest is fixed metadata and the anchor. For a 364-byte block, that fixed cost is large; for a larger object split into many blocks, it amortizes. This is why the product is a block primitive, not a bulk-store format.

The v4 block is 430 bytes. Its 24-byte header adds a key-version byte, a 4-byte epoch, an 8-byte nonce, a layout byte, and context fields. The RS region, fingerprint, and anchor are the same; the v4 anchor covers the extended header and uses domain separation for the context string. v4 overhead is 66 bytes, or **18.1%**. The extra 16 bytes buy replay, forward-date, key-version, and tenant rejection. That is a deliberate price for a real safety property.

Two layouts are supported. The split layout (v1) assigns payload bytes 0–181 to half 0 and 182–363 to half 1. The interleaved layout (v3) assigns even-indexed bytes to half 0 and odd-indexed bytes to half 1. Interleaving is a permutation, not extra redundancy. It repairs 4-byte contiguous bursts that the split layout misses; it does not help with 5-byte bursts or with frame shifts. v2 remains the default; v3 is opt-in because parity bytes differ.

The 2-byte fingerprint is a polynomial hash over Z/231, `sum(b_i * 2^i) mod 231`. It is not a CRT product code, despite the old `crt231` name; the name was changed. It is used as a cheap pre-filter in deep searches and as an explicit diagnostic at verify time. It is not an error locator. Its 2-byte size suggests 53,361 buckets, but the measured filter pass rate is about 1/525 because `2` has order 30 modulo 231, so only 30 distinct weights exist across 186 positions. The README records this so the 2 bytes are not over-read. The library does not use the fingerprint for correction; the deep search uses it only to prune candidates before the anchor.

### 2.2 The certificate and the compact receipt

The classic certificate is 10 bytes: up to two `(position, magnitude)` pairs per half, each position and magnitude one byte. A verifier checks the shape, applies the pairs to the stored word, recomputes the four syndromes per half, requires them to be zero, checks the result equals the claimed data, and checks the anchor. Exit code 0 means accepted; 1 means rejected. No decoder code is involved.

The compact 5-byte receipt is a version byte plus two 16-bit codes, one per half. Each half has 1 + 186 + C(186,2) = 17,392 possible one- or two-error patterns. That needs 15 bits per half, so 30 bits plus a version tag. The 5-byte format is not minimal because the version byte is an explicit format tag. The 4-byte version-3 receipt ranks the 17,392 patterns bijectively into 15 bits per half using a combinatorial number system, then packs two 15-bit codes and a 2-bit version tag into exactly 32 bits. It is the information-theoretic minimum for this receipt payload. The shipped implementation fixed a canonicality bug found during testing: a one-error receipt on an already-clean half recomputed magnitude zero, which is a no-op and could let a tampered receipt through. The verifier now rejects zero magnitude for a claimed one-error receipt. Legitimate receipts are unaffected because a real error magnitude is never zero.

The deep repair path adds a 3-error certificate (`cert3_t`, up to three pairs per half). It is used for the empirical 3-in-one-half case. Its certificate is certified by the anchor, not by the minimum-distance uniqueness argument, because two codewords can both lie within distance 3 of a received word. The verifier applies the certificate, requires zero syndromes, compares the claimed payload, and checks the anchor. That is why the 3-in-one-half claim is empirical and keyed, not algebraic.

### 2.3 Erasure recovery and the known-location case

If the verifier already knows which bytes are damaged — a bad-sector list, a scrub report, or a repair-server manifest — no receipt is needed. `h86v2_recover_erasures()` solves up to four parity equations per half over GF(256), checks the syndromes are zero, checks the anchor, and writes the payload. Up to four erasures per half are recoverable by the RS bound. `h86v2_recover_erasures_ex()` goes further: with `f` erasures the 4×f system has rank at most 4, so for f = 5 the solution set has 256 members and for f = 6 it has 65,536; every member is a valid codeword because the syndromes vanish by construction. The anchor picks the right one. The budget is caller-controlled, and the call fails rather than exceeding it.

Measured: f ≤ 4, 20,000/20,000 exact; 5 erasures in one half, 10,000/10,000 exact with zero wrong payloads; 5 in both halves at a 65,536 budget, 50/50; 7 erasures in one half at a 16.7M budget, 20/20 exact at about 0.40 s; a wrong location, wrong key, and over-budget request each rejected 1,000/1,000. A block whose fingerprint bytes are damaged still recovers, 2,000/2,000, via an unfiltered fallback pass. The fingerprint pre-filter removes about 99.8% of anchor work; without it, the same deep cases cost 0.44 ms, 109 ms, and 56 s respectively. This is a compute-for-redundancy trade with a caller-bounded budget, not free capability.

### 2.4 HelixGuard: a product-shaped CLI

HelixGuard is the narrow product surface. It seals a 1–364-byte payload into a 414-byte interleaved or split block, repairs a corrupted block, and emits a 4-byte v3 receipt. Its `verify` command accepts an optional receipt for a clean block; if the block is corrupt and no receipt is supplied, it fails closed with `"reason":"missing_receipt"`. All commands print one JSON object and use exit codes 0/1/2 for success/valid, invalid/unrecoverable/fail-closed, and usage/IO error.

The 20-check acceptance test covers clean verify, clean decoder not used, repair verdict, receipt path and 4-byte size, repaired verdict, wrong payload rejected, tampered receipt rejected, missing receipt rejected, tampered repaired block rejected, beyond-radius refused, burst repair and independent verification, and both split and interleaved layouts. The built-in selftest is 62 cases: 1 clean, 40 single-error repairs, 20/20 burst-4 repairs, 40/40 single-bit receipt mutations rejected, 1/1 beyond-radius refused, and 0 silent corruptions. The core conformance suite is 24 checks, including a single-byte sweep of 372 repaired + 37 rejected + 5 normalized per layout, 0 silent corruptions, and compact v2/v3 both at 377/414.

One bug surfaced by this product work: the first CLI passed the caller's claimed buffer as the compact4 verifier's output buffer, so a wrong payload could be accepted. The fix uses a separate recovered buffer, compares it to the claimed data, and compares the clean path. The 20-check test now includes wrong-payload rejection. This is the kind of negative control a product needs before anyone trusts a receipt.

### 2.5 What the product is not

It is not a filesystem, RAID, object store, key-management service, or multi-chunk/whole-file erasure recovery. It does not provide confidentiality: blocks are plaintext. It does not provide freshness in v1/v2/v3; v4 does. It does not authenticate in unkeyed mode; the SHA-256 anchor is an error-detecting checksum, not a MAC, and anyone who can rewrite the file can recompute it. It does not guarantee 4-in-one-half repair, 5-byte bursts, or recovery beyond the listed erasure budget. It is not a drop-in production codec: mature libraries and systems (PAR2, ZFS RAID-Z, Ceph, ISA-L, hardware ECC) are faster, better supported, and better analyzed for their use cases. The honest use is as a small, auditable component and a teaching/reference implementation, with HelixGuard as a product-shaped proof of the verifier workflow.

## 3. Why it could matter

Three ordinary problems converge on this block.

**First, repair trust.** Storage systems already know which shards are missing. The expensive question is who rebuilds the data and whether the client should believe the result. In a trusted internal system, the answer is simple: the system repairs itself. In a multi-party, edge, or outsourced setting, the repairer may be a third party, a buggy helper, or an adversary. The client should not have to run a full decoder to check a 414-byte block, and it should not have to trust a party that may not have the key. A 10-byte certificate moves the correctness decision to a small verifier that applies arithmetic and checks one MAC.

**Second, blind repair.** If the data is encrypted, the repairer should not need to read it. A useful repair service can work on ciphertext, return a repaired ciphertext block plus a certificate, and let the client decrypt and verify. The codec's correction layer is algebraic and does not care whether the input bytes are plaintext or ciphertext. That makes encrypted blind repair a natural next layer, provided the AEAD tag, nonce, and key management are designed and tested. It is not there today.

**Third, known-location recovery beyond the algebraic bound.** When a bad-sector list or scrub report tells the system exactly which bytes are bad, the system can solve the parity equations and use the anchor to pick the right candidate even when the number of erasures exceeds the RS radius. This is a compute-for-redundancy trade: five erasures in one half cost about 0.02 ms, seven cost about 0.40 s, and the caller must bound the search. It is useful for archival/field scenarios where locations are known and the count is high, but it is not a substitute for more parity.

### 3.1 Buyer scenarios

| Scenario | Why the block fits | What must be true |
|---|---|---|
| Edge/field storage with unreliable nodes | Small blocks, known bad-sector list, low-latency repair, untrusted helper | Freshness/epoch, key management, AEAD, container, orchestration |
| CDN/aggregator or backup tier | Repair can be outsourced; client verifies without trusting the helper | Tenant isolation, replay rejection, audit, cost per TB |
| Archive/compliance with retention and access control | Verifiable repair plus tenant/epoch binding; blind repair keeps data confidential | Encryption, key rotation/revocation, legal/audit review |
| DNA/optical/archival channel with indels | Frame/alignment layer plus inner block; H86v2 is the inner substitution code, not the frame layer | Real channel model, synthesis/sequencing noise, strand loss, coverage |
| Storage system needing a repair oracle | A small library a larger system can call; certificate checked by the system's client | Integration, chunking, performance, failure modes, support |

The DNA spike is a good example of the limits. H86v2 has no frame concept. A single insertion or deletion shifts every downstream nucleotide, so the fixed-frame decode sees roughly half the block as corrupt and the inner RS code cannot recover it. A bounded single-edit alignment recovers one frame error perfectly when there are no substitutions; with substitutions, the residual failures are the inner code's per-half radius, not the frame. Two indels need a marker/gap design. H86v2 is a strong inner code, not a DNA storage system.

### 3.2 Market context, with the caveat that market estimates are not a thesis

Published 2026 estimates vary widely by scope. The table below is a context set, not a forecast and not a claim that H86v2 will capture a share.

| Market | 2026 estimate | Forecast | CAGR | Source / scope |
|---|---:|---:|---:|---|
| Cloud storage | $150.28B | $327.81B by 2030 | 21.5% | The Business Research Company, Cloud Storage Global Market Report 2026; storage services revenue |
| Decentralized storage | $937M | $4.82B by 2035 | 19.97% | Global Market Insights, Decentralized Storage Market 2026–2035; crypto-native/P2P storage |
| Decentralized storage (alternate) | $3.51B | $8.81B by 2030 | 25.9% | The Business Research Company, Decentralized Storage 2026–2030; broader blockchain/P2P definition |
| Data recovery services | $6.04B | $10.3B by 2030 | 14.3% | The Business Research Company, Data Recovery Services 2026–2030; reactive recovery services |
| Erasure coding | $0.5B (2026) to $1.2B (2033) | — | 10.5% | One vendor report; coding software/solutions scope |
| Erasure coding (alternate) | $1.52B (2024) to $4.07B (2033) | — | 13.2% | Another vendor report; broader EC market definition |
| Erasure coding (broad) | $4.2B (2024) | — | 11.2% to 2030 | Strategic Market Research; includes deployment/application scope |

The spread is the finding. A 2026 erasure-coding estimate of $0.5B and another of $15.53B differ by more than 30×; the difference is whether the report counts coding software, storage systems, deployment services, or all of it. This report therefore uses the broad categories only to show that the surrounding markets are large and growing, and uses a bottom-up worksheet for the actual beachhead. A single point estimate from a press release would be false precision.

**Bottom-up planning worksheet.** Assume 2,000 relevant deployments in the beachhead (edge/field/archive operators running erasure-coded storage with a repair or availability requirement), at $5,000 per deployment per year for a managed verifiable-repair or repair-assurance component. That is $10M serviceable annual revenue at 100% penetration. A 1% share is $100k ARR; 5% is $500k ARR. These are planning assumptions, not measured demand. Replace them with design-partner data: actual accounts, actual nodes/objects, observed price, and observed conversion. The worksheet is there to let an investor stress-test the arithmetic, not to assert a market size.

A second worksheet shows the cost side. If a deployment has 200 TB of erasure-coded data and repair overhead is 10% of storage cost, a $0.01/GB-month storage assumption gives roughly $24,000/month of protected storage, or about $288,000/year. A repair-assurance fee of $5,000/year is about 1.7% of that storage cost. That is a plausible willingness-to-pay range for a component that reduces repair risk, but it is a range, not a quote. The real price depends on the buyer's storage spend, repair frequency, and the cost of an undetected corruption.

### 3.3 Why now

- **Erasure coding is standard, not experimental.** HDFS, Ceph, Azure, Facebook f4, Google Colossus, Backblaze Vaults, and others use RS or LRC codes with overheads between 1.18× and 1.50×. The engineering problem has moved from "can we code?" to "how do we repair efficiently, bound recovery, and verify the result?"
- **Verifiable storage is becoming a buying criterion.** Filecoin's 2026 Onchain Cloud roadmap includes proof-of-data-possession, SLA-driven markets, and proof-backed compute; Walrus targets programmable blob storage with availability certificates. Whether decentralized networks capture a meaningful share of cloud storage remains open, but the techniques — content addressing, erasure coding, storage proofs, verifiable retrieval — are crossing into conventional systems.
- **Data growth and edge/field deployment increase repair pain.** More data is stored farther from the data center, on devices and media with higher loss rates. Repair that is cheap, auditable, and outsourceable has a clear operational payoff.
- **Browser/WASM delivery is mature.** A client-side verifier can run in a browser or a small runtime with no local toolchain. That lowers the integration cost for a repair-assurance component and makes a demo or pilot easier than a server-only audit.
- **Privacy and tenancy requirements make blind repair more attractive.** Regulators and customers increasingly want data unreadable to the operator or the repair party. Encryption plus verifiable repair is a more credible story than encryption alone.

The counterweight is that the market estimates are noisy and the product is early. The thesis should be tested with paid pilots, not with a larger market slide.

## 4. Architecture and the design case

### 4.1 The code

Each half is a systematic Reed–Solomon codeword over GF(256): 182 data symbols and 4 parity symbols, length 186. The evaluation points are `alpha^j`, `j = 0..185`, distinct because 186 < 255 = ord(alpha). The generator polynomial has roots `alpha^0..alpha^3`, so the minimum distance is `n - k + 1 = 5`. The Singleton bound gives `d <= 5`; the MDS argument gives `d >= 5` because any four columns of the Vandermonde parity-check matrix are independent. The C suite exercises the layout; the Lean model assumes `d_min >= 5` as a hypothesis and proves the metric consequences separately.

The payload is 364 bytes. In split layout, half 0 is bytes 0–181 and half 1 is bytes 182–363. In interleaved layout, half 0 is even-indexed bytes and half 1 is odd-indexed bytes. The parity bytes are appended after the data in each half. The on-disk order is header, payload, parity, fingerprint, anchor; the decoder knows the layout from the version byte. The v4 header stores the layout explicitly at offset 19.

The 2-byte fingerprint is `poly231(data, 364)`, a polynomial hash modulo 231. It is linear in the byte values, so the delta for a candidate repair is a sum of a few multiply-adds. That is why it can prune a large candidate list cheaply. It is not a CRC with a known error-locator property, and it is not used to locate errors in the shipped library.

The anchor is HMAC-SHA256 with a caller-provided key, or SHA-256 when no key is given. In keyed mode, the anchor is a MAC over the first 382 bytes (or the v4 equivalent). In unkeyed mode, it is a checksum. The distinction is central: keyed mode can authenticate against an adversary who does not have the key; unkeyed mode can detect corruption but cannot authenticate against an adversary who can rewrite the file and recompute the checksum.

### 4.2 The certificate check

The verifier's work is deliberately small and auditable:

1. Check the certificate shape: up to two pairs per half, positions in range, magnitudes nonzero for a one-error claim, no zero magnitude for a claimed one-error receipt.
2. Apply each pair to the corresponding half of the stored block.
3. Recompute the four syndromes per half; require all zero.
4. Compare the corrected half/payload to the claimed data.
5. Recompute the anchor over the corrected block and compare to the stored anchor.

If all checks pass, the claim is either the unique codeword within distance 2 of the stored word (Theorem 1) or, beyond radius 2, the authenticated original payload (Theorem 2, conditional on tag collision resistance). If any check fails, the verifier rejects. It does not attempt to repair further, and it does not run a decoder.

The deep certificate is different: it can contain up to three pairs per half. It cannot use the distance-5 uniqueness argument because two codewords can both be within distance 3. It is accepted only when the corrected block is a valid codeword, matches the claimed payload, and passes the anchor. That is why the 3-in-one-half path is keyed/empirical and why the report does not present it as an algebraic guarantee.

### 4.3 v4: context, epoch, key version, tenant

The v4 block adds the missing lifecycle context. The 24-byte header includes a key-version byte, a 4-byte epoch, an 8-byte nonce, a layout byte, and a context string passed separately. The anchor covers the extended header and the context with domain separation. The API takes a current key version and epoch (and an optional context) and rejects:

- an old epoch (replay),
- a forward-dated epoch,
- a key version newer than the current version,
- a different tenant/context,
- a stale corrupt block during repair (it refuses rather than repairing under an expired epoch).

The v4 test passes 20 checks, including clean verify, replay old epoch, forward-dated, newer key version, cross-tenant, repair within window, repaired clean, stale corrupt rejected not repaired, legacy v1 still working, v4 interleaved, v4 unkeyed, repair for cert, and cert rejected for stale epoch, wrong context, and kv > current. The v4 fuzz reports 3,000 repaired-ok, 5,551 reject-ok, 2,919 stale-reject, 0 failures.

This is Layer A complete. It does not make the block a system: there is still no encryption, no object container, no orchestration, and no production key server. But it converts the codec from "correct bytes" to "verifiable repair of a specific version of a specific object under a specific key version and tenant." That is the difference between a primitive and a claim a buyer can build on.

### 4.4 What is not new

Reed–Solomon (1960), Berlekamp–Massey/Chien-style decoding, HMAC and SHA-256, certificates, list decoding, and checksum-aided candidate pruning are all known. The CMU thesis describes a generic black-box construction combining list-decodable codes with hashing to guarantee unique recovery with side information; List-GRAND generates candidate error patterns and tests codebook membership. The patent family US12693792B2 describes embedding slice verification information so one entity can rebuild on behalf of another while the recipient asserts the rebuilt slice's validity. Komodo proves Reed–Solomon shard validity before decoding. H86v2 is a small implementation and test of a known property for one fixed block, with a measured frontier and a refusal guarantee. The report says this in the README and repeats it here so the investor case is not built on a novelty claim it cannot support.

### 4.5 Design choices and their costs

| Choice | Why | Cost / caveat |
|---|---|---|
| Two RS(186,182) halves instead of one [372,364] | GF(256) length limit; two clean codewords; 8 parity bytes | 3 errors in one half are outside algebraic radius; 4 in one half impossible |
| 4 parity per half | t=2; 4 syndromes; 13.7% block overhead | 3-in-one-half requires anchor-assisted search; 4 requires 8 parity |
| 32-byte HMAC/SHA-256 anchor | Strong tag; cheap to check; binds payload and metadata | 32 of 50 overhead bytes; unkeyed mode has no authenticity |
| 2-byte Z/231 fingerprint | Cheap pre-filter/diagnostic; ~1/525 pass rate, not 1/53,361 | Not a locator; don't over-read the bucket count |
| 10-byte classic certificate / 4-byte compact receipt | Verifier runs no decoder; compact is information-theoretically minimal for the pattern | Compact assumes exactly one/two errors per half; deep 3-error path needs cert3 |
| v4 24-byte header | Epoch, nonce, key version, layout, context | 18.1% overhead; migration from v1/v3; no encryption yet |
| Interleaved v3 layout | Fixes 4-byte bursts; permutation, no extra parity | Not 5-byte bursts; not frame alignment; parity differs from v2 |
| HelixGuard CLI | Product-shaped fail-closed verifier and negative controls | Single block; unkeyed v1-v3 only; no DNA channel or key service |

## 5. What was measured

All numbers in this section are from the working tree unless labeled "documented." The fresh run was `make test`, which builds and runs the C suite, CLI hardening, CLI fuzz, v3 cross-check, compact APIs, v4 tests/fuzz, deep repair/erasure, frontier conformance, HelixGuard, and the core selftest. The command exited 0 with `RESULT: ALL PASS` at each stage. The environment is the local WSL toolchain: gcc with `-O2 -std=c11 -Wall -Wextra -Werror`, native binaries, synthetic in-memory faults. Timings are per 414-byte block, warm cache, not a production throughput claim.

### 5.1 The fresh acceptance run

| Check | Result |
|---|---|
| Property fuzz, 100,000 trials | clean-verify 0; repair-ok 32,878; cert-own 32,878; cert-other 3; violations 0 |
| Exhaustive single-byte sweep | keyed and unkeyed: 96,135 repaired + 9,435 unrecoverable per mode; 211,140 cases; 0 bad |
| Key-length edges | 10 lengths checked, 0 bad |
| CLI hardening | ALL PASS |
| CLI fuzz | 5,000 trials, failures 0, root pollution 0 |
| v3 cross-check | 200/200 blocks byte-identical to independent Python reference |
| Compact API | ALL PASS |
| Compact4 exhaustive | 703,408 repair/check cases; 421,788 agreements, 0 disagreements; zero-code 372/372 rejected; invalid 15-bit codes 0 accepted; valid receipt against different support 200,163/200,163 rejected |
| v4 test | 20/20 checks pass |
| v4 fuzz | 3,000 repaired-ok, 5,551 reject-ok, 2,919 stale-reject, 0 failures |
| Deep repair | 3 errors in one half: 20,000/20,000 exact, 0 wrong, 8.966 ms/block; `h86v2_repair` still refuses 3-in-half: 5,000/5,000; cert3: 5,000/5,000 accepted, 5,000/5,000 rejected for tampered position/magnitude/key/claim |
| Deep erasure | f≤4: 20,000/20,000; 5 erasures one half: 10,000/10,000; 5 in both: 50/50; 7 erasures: 20/20; negatives 1,000/1,000 each |
| Frontier | 12 checks, 0 failures; 1/2/3 errors anywhere 600/600; 4 in one half 0/600 accepted; 6/7/8 beyond frontier 0 accepted; keyed 3-in-half 3,000/3,000 |
| HelixGuard | 20/20 checks passed |
| Core selftest | 24 checks, 0 failures |
| Formal Lean | 0 errors, 0 warnings |

The 100,000-trial fuzz is intentionally not a 100% repair test. It corrupts 1–8 arbitrary bytes in the 414-byte block and feeds arbitrary certificates and claims. Only 32,878 trials were repairable; the rest were beyond radius, malformed, or otherwise refused. The pass condition is the absence of violations: no false-clean verify, no silent wrong repair, no accepted forged claim, and every successful repair's own certificate verifies. A fuzz that demanded 100% repair at 8 errors would be measuring the wrong thing. The frontier test is the one that pins the exact capability boundary.

### 5.2 The capability frontier

The frontier test corrupts N scattered positions in the data+parity region (offsets 8–379) and classifies recovered / refused / silent-wrong. The measured shape:

| Errors E | Recovered | Refused | Silent wrong |
|---|---:|---:|---:|
| 1, 2, 3 (any distribution) | 100% | 0 | 0 |
| 4, 2+2 across halves | 2000/2000 | 0 | 0 |
| 4, 3+1 | 1998/2000 | 2 | 0 |
| 4, 4+0 (one half) | 0/2000 | 2000 | 0 |
| 5 | 63% | 37% | 0 |
| 6, 7, 8 | 0% | 100% | 0 |

Keyed 3-in-one-half specifically: 20,000/20,000 recovered, 0 refused, 0 wrong in the deep path; the plain `h86v2_repair` still refuses 3-in-half 5,000/5,000. The 3+1 case has 2/2000 refusals, likely a tie/edge case in the deep search; it is a safe refusal, not a silent wrong. The 4+0 case is the rate wall: four errors in one half need eight syndromes, and the block has four. The implementation refuses every time. Beyond E=5, the anchor-assisted search is not expected to succeed; the frontier confirms 0/600 accepted at E=6, 7, and 8.

The cost when the deep path succeeds is about 9 ms per block for 3 errors in one half (fresh `repair_deep` mean), versus about 6.7 µs for an ordinary 2-error repair. The 4+0 case is not a missing solver; it is information-theoretic. Any fix requires more parity in that half, i.e. a different rate trade-off, not a better decoder.

### 5.3 Erasure recovery past the RS bound

| Budget / case | Measured |
|---|---|
| f ≤ 4, max_candidates=1 | 20,000/20,000 exact; 0.01 ms |
| 5 erasures, one half, budget 256 | 10,000/10,000 exact, 0 wrong; 0.018 ms |
| 5 erasures in both halves, budget 65,536 | 50/50 exact; 1.6 ms |
| 7 erasures, one half, budget 16.7M | 20/20 exact; 0.40 s |
| 5 erasures + damaged fingerprint | 2,000/2,000 exact via unfiltered fallback |
| Wrong location / wrong key / over-budget | 1,000/1,000 rejected each |

The fingerprint pre-filter removes about 99.8% of anchor work. Without it, the same cases cost 0.44 ms, 109 ms, and 56 s; with it, 0.018 ms, 1.6 ms, and 0.40 s. That is the difference between a practical deep-recovery path and a research experiment. The budget is explicit: the API takes `max_candidates` and fails rather than exceeding it. The 5-in-both-halves 50/50 result is a budget/candidate-set effect, not a correctness bug; 5 erasures in both halves have a 65,536-member solution set per half, and the test used a 50/50 sample. The report should not overread that cell.

### 5.4 Receipts and compact formats

The classic certificate is 10 bytes. The compact v2 receipt is 5 bytes (version + two 16-bit codes). The compact v3 receipt is 4 bytes (two 15-bit codes + a 2-bit version tag). The support-space audit enumerates all 17,392 patterns per half: 1 empty + 186 one-error (182 data, 4 parity) + 17,205 two-error (16,471 data/data, 728 data/parity, 6 parity/parity). Each half has 17,392 valid 15-bit codes out of 32,768 (53.08%); the 30-bit receipt has 17,392² = 302,481,664 valid combinations out of 2³⁰ (28.17%). The exhaustive run covers 703,408 repair/check cases across both layouts and keyed/unkeyed modes, all 255 nonzero one-error magnitudes, and two- or eight-magnitude pairs per two-error support. It independently decodes the emitted 15-bit code, solves magnitudes with a separate GF(256)/Gaussian-elimination implementation, applies the repair, and asks the library verifier to accept: 421,788 agreements, 0 disagreements. It flips all 32 bits of a receipt on 171,264 base cases (0 accepted), tries all 15,376 invalid 15-bit codes per half (0 accepted), presents a zero-code receipt against a one-error half (372/372 rejected), and presents a valid receipt against a genuinely different support (200,163/200,163 rejected).

The canonicality bug from spike 008 was real: a one-error receipt on an already-clean half recomputed magnitude zero, a no-op, and a tampered receipt could be accepted (533,200/3,200,000 mutations in that spike). The fix rejects zero magnitude for a claimed one-error receipt. The 4-byte receipt test now includes 3,200,000 single-bit mutations, 100,000 wrong-version tags, 100,000 wrong keys, and 100,000 beyond-radius cases; all negative controls are rejected. The audit harness had two bugs of its own — a two-error case with a zero magnitude (actually a one-error case) and an oracle that checked the version tag in byte 0 instead of the top two bits of the 32-bit word. Both were fixed in the test, not the library; the reported library results are from the corrected harness.

### 5.5 Formal verification and expert review

`formal/H86v2Proofs.lean` uses Lean 4.36.0 and core Lean only, no mathlib, Finset, or Set. It proves:

- Hamming distance is symmetric, zero iff equal, and obeys the triangle inequality.
- Theorem 1: if a code has minimum distance at least 5, at most one codeword is within distance 2 of a received word. `d_min >= 5` is a hypothesis; the concrete `186 - 182 + 1 = 5` is justified separately by the Singleton/MDS argument and exercised by the C suite.
- Theorem 2: if the verifier accepts a claim and the stored tag belongs to an original payload, the claim equals that payload, conditional on `tag_collision_resistant`. The earlier single `anchor_injective` axiom was split into a proved `canon_injective` lemma and an explicit collision-resistance assumption.
- Combined corollary: an accepted repair is both the unique nearby codeword and the authenticated original.

`make formal` currently reports 0 errors, 0 warnings. The model does not formalize SHA-256/HMAC security, the concrete GF(256) minimum distance, side-channel resistance, or C-to-model compiler correctness. The threat model states these boundaries explicitly.

The independent three-expert panel (coding theory, cryptography, Lean) reviewed the first model. The coding theory and Lean reviewers returned `sound: true`; the cryptography reviewer returned `sound: false` with findings: a bundled injectivity axiom that conflated tag collision resistance with canonicalization; missing replay/stale-block scope; missing key lifecycle; mislabeled unkeyed mode; incomplete side-channel scope; and missing domain separation. Every finding was addressed: the axiom was split, the limitations were written into the threat model, and the model was reissued. No code defect was found. The panel's disposition is recorded in `THREAT_MODEL.md`.

### 5.6 Stress beyond the suite

| Probe | Scale | Result |
|---|---|---|
| Property fuzz, fixed seed 424242 | 5,000,000 trials | 0 violations (documented audit) |
| Property fuzz under ASan/UBSan, 5 seeds | 1,000,000 trials | 0 violations (documented audit) |
| Exhaustive single-byte corruption | 414 offsets × 255 values × 2 modes = 211,140 cases | 0 bad; 96,135 repaired + 9,435 unrecoverable per mode |
| Key-length edges | 1, 2, 7, 16, 31, 63, 64, 65, 128, 1000 | 0 bad |
| Compact4 bit mutations | 3,200,000 | 0 accepted |
| Compact4 wrong version/key/beyond radius | 100,000 each | 0 accepted |
| Deep repair keyed 3-in-half | 20,000 | 20,000/20,000 exact, 0 wrong |
| Deep erasure 5 one half | 10,000 | 10,000/10,000 exact, 0 wrong |
| Frontier 32,000+ trials | E=1..8 | 0 silent wrong |

The 5,000,000-trial and 1,000,000-trial figures are from the audit record, not re-run in the fresh `make test`; the fresh run re-executes the 100,000-trial property fuzz and the 211,140-case exhaustive sweep. The report distinguishes the two so a reader knows what was reproduced today versus what is documented from the audit.

### 5.7 Performance

| Operation | Measured |
|---|---|
| verify | 2.696 µs/block |
| encode | 3.832 µs/block |
| repair (2 errors, successful) | 6.651 µs/block over 200,000 successful repairs |

These are native `-O2` timings on the local host, tight C loops over the real API, warm cache. The README previously reported ranges of roughly 2.4–2.9 µs verify, 3.6–4.1 µs encode, and 6.1–7.4 µs repair; the fresh run sits inside those ranges. Run-to-run variance on this host is wider than the differences between implementations. The deep 3-in-one-half path is about 9 ms per block, three orders of magnitude slower, because it hypothesizes locations and enumerates candidates. The verifier path is the cheap one: about 2.7 µs, dominated by the HMAC/SHA-256 and syndrome checks. These are per-block software numbers, not FLOPS, not durability, and not a production throughput claim.

### 5.8 What was not measured

- No production durability or write-amplification measurement; the block is synthetic and in-memory.
- No real DNA channel, synthesis/sequencing noise, strand loss, or coverage model; spike 016 is a bounded synthetic experiment.
- No multi-object/multi-block container, no chunk-level erasure, no whole-file recovery.
- No encryption, blind repair, key server, rotation/revocation, or tenant audit beyond the v4 context checks.
- No hardware/performance benchmark against ZFS RAID-Z, Ceph, PAR2, or a production object store.
- No paid pilot, customer interview, or willingness-to-pay study.
- No formal proof of SHA-256/HMAC security, side-channel resistance, or compiler correctness.

These gaps are the roadmap and the diligence agenda. They are listed here so the report does not imply more than the tests show.

## 6. Comparable systems and prior art

### 6.1 Production erasure coding

The 2026 ACM survey of erasure coding for storage lists production deployments with reported parameters. The table is a comparability check, not a claim that H86v2 competes on the same axis.

| System | (n,k) | Redundancy | Note |
|---|---:|---:|---|
| Google Colossus | (9,6) | 1.50 | Large-scale cluster |
| Quantcast File System | (9,6) | 1.50 | Distributed file system |
| Hadoop Distributed File System | (9,6) | 1.50 | RS coding; RS(6,3) common default |
| Baidu Atlas | (12,8) | 1.50 | Distributed storage |
| Facebook f4 | (14,10) | 1.40 | Meta graph storage |
| Yahoo Cloud Object Store | (11,8) | 1.38 | Object store |
| Microsoft Azure Storage | (16,12) | 1.33 | Local Reconstruction Codes, not RS |
| Tencent Ultra-Cold Storage | (12,10) | 1.20 | Cold/archival |
| Pelican | (18,15) | 1.20 | Wide-stripe |
| Backblaze Vaults | (20,17) | 1.18 | High-redundancy, low-overhead target |

H86v2's RS region is 186/182 = 1.022 per half, or 372/364 = 1.022 for the two halves, before the 8-byte header, 2-byte fingerprint, and 32-byte anchor. The whole block is 414/364 = 1.137. So the coding overhead is much lower than the production systems above, but the fixed metadata is high relative to a 364-byte payload. That is the right trade for a tiny block with a strong tag and a certificate; it is not the right trade for a large object store, where chunking would amortize the fixed bytes.

### 6.2 Prior art and what it means

| Prior work | What it contributes | Relation to H86v2 |
|---|---|---|
| US12693792B2, "Generating a trusted rebuilt appended encoded data slice" (priority back to 2015) | Embeds slice verification information so one entity can rebuild on behalf of another while the recipient asserts the rebuilt slice's validity | Same trust-boundary idea; H86v2 is a small implementation and test of it for one 364-byte block, with a compact receipt and v4 context |
| Komodo (Rust library, JOSS 2026) | Cryptographic proof of Reed–Solomon shard validity; checks shard validity before any decoding attempt | Same "prove before decode" shape; Komodo is a library/protocol, H86v2 is a fixed-block codec + certificate CLI |
| CMU thesis, Wang (CMU-CS-15-136, 2015) | Generic black-box construction combining list-decodable codes with hashing to guarantee unique recovery with side information | H86v2's anchor-as-list-pruner is exactly this pattern; the thesis describes it, H86v2 implements it |
| List-GRAND (2021) | Generate candidate error patterns, test codebook membership | The deep 3-in-one-half search is GRAND-style list enumeration with an anchor check |
| ZFS RAID-Z, PAR2, Ceph, HDFS, Azure LRC | Production erasure coding, repair, and integrity | They are systems/libraries with different trust and performance models; they do not provide the same client-side decode-free certificate for an untrusted repairer |
| Filecoin/Walrus/Storj/Sia | Decentralized storage markets, proofs, erasure-coded shards, repair | Full systems with economics/coordination; H86v2 is a block primitive that could be a component, not a competitor to the whole network |

The patent and Komodo references are why the README says "What is actually novel here: nothing." The defensible claim is the combination and the evidence: a small, auditable implementation; a measured frontier that distinguishes algebraic guarantee, empirical repair, and refusal; a compact receipt at the information-theoretic minimum; v4 context binding; and a product CLI with fail-closed negative controls. That is a real engineering contribution, but it is not a new code.

### 6.3 Where H86v2 sits

- **Against hyperscaler internal EC:** those systems optimize cost, performance, and repair bandwidth inside a trusted cluster. H86v2 targets the client-side verification problem when the repairer is outside the trust boundary. It is not a replacement for Ceph or Azure; it is a component a system could use for verifiable repair.
- **Against decentralized storage networks:** those networks provide storage markets, proofs, and coordination. H86v2 provides a small block codec and certificate. It could be used inside a network's repair path, but it does not implement the market, the storage providers, or the retrieval economy.
- **Against backup/DR services:** those are often reactive, labor-intensive, and expensive. H86v2 is online, per-block, and verifiable, but it is not a full recovery platform and does not handle media-level failure.
- **Against coding libraries:** ISA-L, PAR2, and similar libraries encode/decode efficiently. They generally do not provide a short, independently checkable repair certificate that a client can verify without trusting the decoder, and they do not provide v4 freshness/tenant binding. H86v2's differentiator is the verification workflow and the negative tests, not raw encode/decode speed.

The honest moat assessment: the primitive is known, the code is small, and a competent team can reimplement it. The moat, if any, comes from the system around it — tested v4 context binding, blind repair, container/orchestration, pilot data, and integration with a buyer's storage stack. The report should not claim a code-level moat. It should claim a measured, auditable component and a credible path to a verified blind-repair workflow.

## 7. Roadmap and milestones

### 7.1 Layer status

| Layer | What it adds | Status |
|---|---|---|
| A — context/epoch/key version/tenant | v4 header, domain-separated anchor, replay/forward-date/kv/tenant rejection, certified repair under the freshness gate | Implemented and tested (20/20; fuzz 0 failures) |
| B — AEAD encryption + blind repair | Encrypt the payload, RS-encode ciphertext, repair blind, client decrypts and verifies; tag/nonce/key management | Not started / design only. No encryption in the tree |
| C — object container and chunking | Object header, chunk index, chunk size, manifest, optional cross-chunk parity | Not started |
| D — repair orchestration | Scrub/bad-sector signals, budget-aware repair, untrusted helpers, gossip/re-replication, GC | Not started |
| E — operations | Key rotation/revocation with overlap windows, epoch management, metrics, audit log | Partially covered by v4 checks; production ops not built |

Layer A is the closest to the codec and is the reason the project has a real safety claim today: a replay or cross-tenant block is rejected before it can be accepted or repaired. Layer B is the core product story: a repair party that cannot read plaintext, returning a ciphertext block plus a certificate that the client verifies without trusting the repairer. Layer C makes it a storage system. Layer D makes it operate. Layer E makes it a service.

### 7.2 Milestones

| Milestone | Scope | Success criteria | Rough timing |
|---|---|---|---|
| M1 — clean release and audit | Tagged release, CI, reproducible build, external crypto/format audit, migration notes for v1/v3/v4, HelixGuard packaging | Audit summary with no unresolved critical/high findings; clean build from a clean checkout; documented migration and test report | 0–3 months |
| M2 — blind repair (Layer B) | AEAD/stream-cipher + MAC design, encrypt-then-code, blind repair, decrypt-and-verify, negative tests for ciphertext tampering and repairer blindness | Repairer with block+cert cannot recover plaintext; client accepts verified repair; tampering/blindness tests pass; measured overhead and failure modes | 3–6 months |
| M3 — container and orchestration (Layers C/D) | Object manifest, chunking, cross-chunk parity, budget-aware repair, simulated lying helpers, scrub integration | Large-object round trip with multi-chunk loss; lying helpers rejected; no silent corruption; budget enforcement; measured repair cost | 6–12 months |
| M4 — design partners and paid pilot | Two or three design partners, one paid pilot, integration/support, retention/durability/repair metrics | One repeat customer use case with a measurable outcome; paid conversion or renewal; support/ops review | 9–15 months |

The timing is relative, not a committed schedule. The milestones are ordered so M1 and M2 buy the safety claim before M3/M4 buy the system story. If blind repair cannot be made both correct and blind, the company should not proceed to container/orchestration; that is the go/no-go decision.

### 7.3 What the roadmap deliberately does not do

- It does not claim 4-in-one-half repair or 5-byte burst protection. Those are impossible or outside the current code; adding parity is a different product.
- It does not claim unkeyed authenticity. Layer B must use a real key and a real AEAD/MAC construction; a SHA-256 checksum is not enough.
- It does not claim a general object store or a blockchain/economics layer. The first system is a small-block verifiable-repair workflow, not a hyperscale storage platform.
- It does not claim production throughput at 414-byte blocks. The benchmark is per-block; chunking and amortization are separate work.
- It does not claim a moat from the coding primitive. The moat, if any, is the audited workflow, the negative-test suite, and pilot evidence.

### 7.4 Go/no-go gates

- **After M1:** external audit clean enough to ship; reproducible build; migration plan; no unresolved critical/high findings. If not, do not raise the next round.
- **After M2:** blind repair passes the blindness and tampering tests; overhead is acceptable for the target use case; the client verifier runs without the decoder. If not, the core thesis fails.
- **After M3:** large-object recovery and lying-helper simulation pass; orchestration adds measurable value without breaking safety. If not, keep the component and do not build the platform.
- **After M4:** at least one paid pilot with a measurable outcome and a repeat-use path. If not, the business case is not ready, regardless of technical results.

## 8. Investment case and diligence

### 8.1 What is genuinely notable

- A working, technically audited (AUDIT.md), deliberately non-novel block codec with a decode-free repair certificate and a measured capability frontier: 2 per half algebraic, 3 in one half empirical, 4 in one half impossible.
- A real safety property today, not just a roadmap: v4 context binding rejects replay, forward-dated blocks, newer key versions, and cross-tenant blocks; the certificate path inherits the same gates.
- A compact receipt at the information-theoretic minimum for its pattern set: 4 bytes, with an exhaustive support-space audit and negative controls.
- A product-shaped CLI, HelixGuard, with 20/20 acceptance checks, 62 built-in cases, fail-closed missing-receipt behavior, and wrong-payload/tampered-receipt rejection.
- A rigorous negative-result culture: the README says the primitive is not novel, the report says 4-in-one-half is impossible, the DNA spike says H86v2 is an inner code not a frame layer, and the benchmark is per-block, not production throughput.
- A clear next layer — encrypted blind repair — that makes the codec useful to a buyer who does not trust the repairer and does not want to give it plaintext.

### 8.2 Business thesis

The near-term product is a verifiable repair component and, eventually, a blind-repair service. The buyer is an operator of erasure-coded storage — edge/field, archive, CDN/aggregator, or a storage system — that needs a repair helper it does not fully trust and a client that can verify the result cheaply. The immediate wedge is the certificate workflow: a repairer returns a block plus a 10-byte or 4-byte certificate; the client runs a small verifier and rejects anything that does not check. The larger wedge is Layer B: the repairer never sees plaintext, and the client still verifies the repaired ciphertext.

The QMinSky workbench is not part of this report's core thesis. H86v2 is the storage primitive that the QMinSky vault uses; the investor story here is the primitive and its system path, not the browser desktop. If the company pursues both, the vault is the commercial wedge and the workbench is the showcase. The report should be read that way.

### 8.3 Why now

The market context in §3.2 is large but noisy. The stronger reason for timing is that the engineering problem has matured: erasure coding is standard, repair is a real operational cost, and verifiable/blind repair is becoming a buying criterion. Filecoin's 2026 Onchain Cloud work and Walrus's programmable blob storage show that storage proofs and availability certificates are moving from research to products. At the same time, the decentralized storage market's mixed adoption — provider counts falling, some developer services closing, funded paid usage coexisting with consolidation — is a warning that the open-network thesis is not automatic. A focused component that works inside conventional storage systems may be a more defensible first business than a new storage network.

The company should not claim that it will disrupt hyperscalers or decentralized networks. It should claim a narrow, measurable workflow: trusted-client verification of untrusted repair, with encryption as the next layer. That is a smaller claim, but it is one the current evidence supports.

### 8.4 Use of funds (proposed $1.5M seed)

The allocation is a proposed structure, not a committed budget. It is built to buy a clean release, an external audit, blind repair, and a paid pilot.

| Category | Share | Amount | What it buys |
|---|---:|---:|---|
| Engineering/product | 45% | $675k | Tagged release/CI, v4 hardening, Layer B AEAD/blind repair, container/orchestration prototype, benchmark suite, HelixGuard packaging |
| Security/crypto audit + independent review | 25% | $375k | External review of the v4 anchor, certificate logic, AEAD design, and CLI; remediation and audit summary |
| Design partners/pilots | 20% | $300k | Two or three design partners, one paid pilot, integration/support, customer-visible success metrics |
| Distribution/operations | 10% | $150k | Documentation, developer experience, packaging, pilot operations, legal/compliance review |
| **Total** | **100%** | **$1.5M** | Clean release + audit + blind repair + one paid pilot |

The allocation prioritizes audit before scale. A cryptographic format with a subtle canonicality bug is worse than a slower product; the spike 008 bug is the cautionary example. The audit line is not a contingency; it is the mechanism that makes the safety claim credible.

### 8.5 Milestones and use-of-funds alignment

| Milestone | Timing | Funded by | Evidence required |
|---|---|---|---|
| M1 clean release/audit | 0–3 months | Engineering + audit | Tagged release, clean build, audit summary, migration notes |
| M2 blind repair | 3–6 months | Engineering + audit | AEAD/blind-repair design, implementation, blindness/tamper tests, overhead |
| M3 container/orchestration | 6–12 months | Engineering + pilots | Large-object round trip, lying-helper tests, budget enforcement, cost |
| M4 design partners/paid pilot | 9–15 months | Pilots + distribution | One repeat use case, paid conversion/renewal, support/ops review |

The seed is intended to reach M4 evidence, not to build a full hyperscale system. If the company needs more time, the next round should be raised on pilot data, not on a larger market slide.

### 8.6 Team and operating model

**Team: founders Robert Garrison and Chad Coulter.** The current team is the two founders. No other roles or bios are claimed in this report. The founders built the codec, the tests, the v4 path, the HelixGuard CLI, and the measurement harnesses. The immediate hiring plan, if the company raises, is for the roles the milestones require; this report deliberately does not invent a roster.

Key-person risk is real for a two-person team. Mitigations are documented build and test discipline, CI, paired work on the safety-critical paths, external audit, and a data room with the full test report and reproducible build. The report does not claim a deep bench or a management team; it claims that the work is documented, tested, and auditable.

### 8.7 Risks and mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| Prior art / non-novelty | Investors may discount the technical claim | Lead with the measured frontier, v4 safety property, compact receipt, and product verifier; do not claim a new code |
| 3-in-one-half is empirical, not guaranteed | Selling it as a guarantee would be dishonest and potentially unsafe | Label it empirical/keyed; keep the algebraic guarantee at 2 per half; monitor deep-search edge cases |
| 4-in-one-half impossible | A customer may expect "4 errors anywhere" | Explain the rate wall explicitly; offer more parity or a different code for that requirement |
| No encryption / blind repair today | The core privacy use case is not shipped | Make Layer B the first major milestone; do not sell blind repair before it is implemented and tested |
| No object container / orchestration | The product is a block, not a system | Position as a component; build container/orchestration only after blind repair works |
| Metadata overhead at small block sizes | 13.7% / 18.1% overhead is high for tiny payloads | Chunk larger objects; amortize header/anchor; measure cost per TB, not per block |
| Legacy v1/v3 lacks freshness | Older blocks are replayable | Provide v4 migration; treat v1/v3 as legacy with an explicit compatibility window |
| Cryptographic/implementation bugs | A single canonicality or tag bug can break the safety claim | External audit, fuzz, exhaustive tests, formal model, negative controls, reproducible build |
| Market estimates unreliable | A large TAM slide can obscure a small beachhead | Use bottom-up worksheets, design-partner data, and paid pilots; label all forecasts as planning assumptions |
| Two-person team / key-person risk | Execution risk for a capital-shaped build | Documented build, CI, audit, paired work, hiring plan, data room |

### 8.8 Diligence responses

| Question | Answer / current status | Milestone |
|---|---|---|
| Which single customer use case is paid? | No paid customer yet; design-partner/pilot stage. The verifiable-repair component is the first wedge. | M4: one paid pilot with a measurable outcome |
| What is the moat beyond a demo? | Measured frontier, v4 context binding, compact receipt, HelixGuard fail-closed verifier, negative controls, audit. Not a code-level moat. | M1/M2: audit summary, blind-repair tests |
| Is the primitive new? | No. Prior art includes a 2015-priority patent, Komodo, the CMU thesis, and List-GRAND. The contribution is the implementation, measurement, and workflow. | — |
| Why not just use Ceph/HDFS/ZFS? | They are trusted internal systems or general libraries; they do not provide the same client-side decode-free certificate for an untrusted repairer. H86v2 is a component, not a replacement. | Integration/prototype |
| Can a third party verify a repair without the decoder? | Yes: apply the certificate, check syndromes, compare the claim, check the anchor. HelixGuard and `certify` demonstrate it; the Lean model proves uniqueness/authenticity under stated assumptions. | M1: audit and reproducible verifier |
| What about replay/stale/cross-tenant? | v4 rejects old epoch, forward-dated epoch, newer key version, and different context. v1/v3 are legacy and do not have these checks. | M1: migration/retention policy |
| What about encryption? | Not implemented. Blocks are plaintext. Layer B is the next milestone. | M2: blind repair |
| What is the performance? | 2.696 µs verify, 3.832 µs encode, 6.651 µs repair for a 414-byte block; deep 3-in-one-half ~9 ms. Per-block software numbers, not production throughput. | M3: cost per TB/scale curve |
| What does the test suite cover? | 100k property fuzz, 211k exhaustive single-byte, 5M/1M documented fuzz/ASan, 703k compact4 support cases, 20/20 HelixGuard, 20/20 v4, frontier 12 checks, Lean 0 errors. | M1: clean CI/release |
| What would make this investable? | A paid pilot, measured scale curve, external audit, clean release, closed blind repair, and a repeat-use path. | M4 |

### 8.9 What would make this investable

A repeat customer use case; a measured larger-object recovery story; an independent audit; a clean tagged release; blind repair that is both correct and blind; a scale curve from kilobytes to terabytes; and a production cost per TB that beats the status quo for the target use case. Those are the milestones that turn a strong technical component into an investable business. The technical report is the starting point; the business case is completed by pilots and unit economics.

### 8.10 The one-sentence thesis

H86v2 is a small, technically audited (AUDIT.md), deliberately non-novel erasure-coded block that makes repair verifiable without the decoder, with v4 context binding already implemented and encrypted blind repair as the next product layer; the investment case rests on a named untrusted-repair workflow, a measured safety frontier, and a paid pilot, not on a claim to have invented coding theory.

## 9. What we will measure next

### 9.1 The measurement plan

| Question | Experiment | Metric / pass condition |
|---|---|---|
| Does v4 hold up at scale? | Fuzz v4 with many epochs, key versions, tenants, corruptions, and certificate mutations | 0 stale/forward/kv/tenant acceptances; 0 silent wrong repairs; 0 forged-cert acceptances |
| Can blind repair be made real? | Implement AEAD/stream-cipher + MAC, encrypt-then-code, blind repair, client decrypt/verify | Repairer with block+cert cannot recover plaintext; tampering rejected; verified repair accepted; overhead measured |
| Does the fixed metadata amortize? | Objects from 4 KiB to 10 GiB, chunk sizes 64 KiB/256 KiB/1 MiB, erasure-coded and replicated | Overhead per TB, repair latency, tail latency, CPU/network; compare to baseline |
| Can the frontier be pushed safely? | 3-in-one-half with larger samples, edge cases, malformed certificates, zero magnitudes, parity positions | 0 silent wrong; refusal rate and false-refusal rate; no new acceptances |
| Does orchestration add value? | Simulate lying/miscorrecting helpers, partial repair, budget exhaustion, multi-block loss | 0 silent corruption; 0 unsafe acceptances; measured recovery time/cost |
| Is it faster/better than the status quo? | ZFS RAID-Z, PAR2, Ceph/EC, object-store RS on small/medium/large files | Repair time, CPU, I/O, network, overhead; not just microbenchmarks |
| Will a buyer pay? | Design-partner interviews, paid pilot, price discovery | Willingness to pay, usage, renewal, support cost, measurable outcome |
| Is the release reproducible? | Clean checkout, tagged build, artifact hashes, independent rebuild | Byte-identical or documented reproducible build; audit trail |

### 9.2 First 90 days

1. Freeze a tagged M1 release with the current v4, HelixGuard, tests, and audit prep; produce a clean-build script and artifact hashes.
2. Run an external crypto/format audit focused on the v4 anchor, certificate canonicality, compact receipts, and CLI argument handling.
3. Implement and test Layer B's encryption/blind-repair design in a spike, including the AEAD tag/nonce budget and the encrypt-then-code layout. Do not ship until the blindness and tampering tests pass.
4. Build a scale-curve harness for 4 KiB–1 GiB objects with chunk sizes and repair scenarios; measure overhead, latency, and failure rates.
5. Run two design-partner interviews and one paid-pilot proposal; define the success metric before the pilot starts.

### 9.3 What would change our mind

- If a clean audit finds a canonicality or tag bug that breaks the safety claim, the project pauses until it is fixed and re-audited.
- If blind repair cannot be both correct and blind at acceptable overhead, the core thesis fails; the component may still be useful, but the service story does not.
- If 3-in-one-half proves fragile across edge cases, remove it from the product claim and keep the algebraic 2-per-half guarantee.
- If buyers say they do not pay for verifiable repair and prefer trusted internal repair, the beachhead is wrong; pivot to a different workflow or stay a library.
- If the scale curve shows fixed metadata dominates and chunking does not help, the block size is wrong for the target; re-parameterize the format.

### 9.4 Kill criteria

- A reproducible safety bug that cannot be fixed within the current milestone.
- A blind-repair design that leaks plaintext or cannot be verified without the decoder.
- No paid or design-partner interest after two rounds of interviews and a pilot proposal.
- A cost per TB that is materially worse than the status quo for every plausible use case.
- A team/regulatory constraint that prevents the required audit or key management.

These are not reasons to stop doing the work; they are reasons to stop raising on a thesis that the evidence does not support.

<div class="page-break"></div>

## Appendix A — Reproduce the demo and tests

### A.1 Build and test

```sh
cd /home/sudosudo/h86-v2
make test            # C suite, CLI hardening/fuzz, v3/v4/compact/deep/frontier/HelixGuard
make formal          # Lean proofs (optional; needs Lean 4.36.0)
make helixguard-test # product CLI acceptance test
```

The fresh `make test` exits 0 with `RESULT: ALL PASS` at each stage. `make formal` reports 0 errors, 0 warnings. If the local toolchain needs `LD_LIBRARY_PATH` for `libisl.so.23`, the Makefile handles it; a normal system gcc does not need the fallback.

### A.2 Minimal v4 demo

```sh
cd /home/sudosudo/h86-v2
./h86v2 encode-v4 payload.bin block.h86v4 --kv 3 --epoch 5 --ctx tenantB:obj1
./h86v2 verify-v4 block.h86v4 --kv 3 --epoch 5 --ctx tenantB:obj1
# corrupt one byte, then:
./h86v2 repair-v4 block.corrupt fixed.h86v4 --kv 3 --epoch 5 --ctx tenantB:obj1
./h86v2 certify-v4 block.corrupt payload.bin fixed.h86v4.cert --kv 3 --epoch 5 --ctx tenantB:obj1
# replay:
./h86v2 verify-v4 block.corrupt --kv 3 --epoch 4 --ctx tenantB:obj1   # expected fail
```

The demo uses a 430-byte v4 block. `repair-v4` writes `fixed.h86v4.cert`; `certify-v4` accepts the genuine repair and rejects a stale epoch, wrong context, or newer key version. The classic CLI remains available for v1/v2/v3 blocks.

### A.3 HelixGuard

```sh
cd /home/sudosudo/h86-v2
make helixguard-test
./helixguard/helixguard selftest
./helixguard/helixguard seal payload.bin store.h86v2
./helixguard/helixguard verify store.h86v2 payload.bin
```

The product test is 20/20. The built-in selftest is 62 cases. The JSON output includes `verdict`, `reason`, `decoder_used`, block/payload sizes, and receipt fields where applicable. Exit codes are 0/1/2.

### A.4 Artifact locations

- Source: `/home/sudosudo/h86-v2/h86v2.c`, `h86v2.h`, `Makefile`.
- Tests: `/home/sudosudo/h86-v2/tests/`, `selftest/suite.c`, `helixguard/test_helixguard.py`.
- Formal: `/home/sudosudo/h86-v2/formal/H86v2Proofs.lean`.
- Threat model: `/home/sudosudo/h86-v2/THREAT_MODEL.md`.
- System path: `/home/sudosudo/h86-v2/SYSTEM_PATH.md`.
- Spikes: `/home/sudosudo/h86-v2/spikes/`.
- Product package: `/home/sudosudo/completed-products/helixguard/`.

## Appendix B — Snapshot manifest

Snapshot: working tree at commit `237c92b` ("Add HelixGuard product surface and wire it into make test"), plus uncommitted build artifacts and spike 016. The source tree includes the v4 Layer A work and the freshness tests. The README's main text predates some of this work; this report reflects the current tree.

| Path | What it is |
|---|---|
| `h86v2.c`, `h86v2.h` | Codec, v4 context path, compact receipts, deep repair, erasure recovery, CLI |
| `Makefile` | Build/test targets; toolchain fallback for `libisl.so.23` |
| `tests/` | C harnesses: fuzz, exhaustive, compact, compact4, v4, freshness, deep, frontier, context binding, CLI |
| `selftest/` | Core conformance suite and results |
| `helixguard/` | Product CLI, Python acceptance test, README |
| `formal/H86v2Proofs.lean` | Lean 4 core-only proofs |
| `THREAT_MODEL.md` | Assets, adversaries, assumptions, claim boundaries, expert-panel disposition |
| `SYSTEM_PATH.md` | Layer A→E path from block codec to fundable system |
| `AUDIT.md` | Claims audit, fixes, later spikes, exhaustive audits |
| `spikes/` | 001–017 experiments, including DNA indel/frame and capability frontier |
| `README.md` | Product README; note that its freshness paragraph predates v4 |

## Appendix C — Glossary

- **AEAD**: authenticated encryption with associated data; provides confidentiality and integrity.
- **Certificate**: a short list of error positions/magnitudes that lets a verifier reconstruct and check a repair without a decoder.
- **Context / tenant**: a string binding a block to an object/tenant/domain; v4 includes it in the anchor.
- **d_min**: minimum Hamming distance between distinct codewords; here 5 per half.
- **Epoch**: a monotonic generation/period bound into the anchor; old epochs are replayed and rejected.
- **Erasure**: a known-lost symbol/location; erasure recovery solves parity equations for the missing symbols.
- **GF(256)**: Galois field with 256 elements; the alphabet for the RS code.
- **HMAC**: keyed hash-based message authentication code; used as the keyed anchor.
- **Key version (kv)**: a version label for the key; a newer kv than the current one is rejected.
- **MDS**: maximum distance separable; an [n,k] RS code with d = n-k+1.
- **Nonce**: a unique value in the v4 header to prevent replay/reuse within an epoch.
- **Receipt**: the compact 4- or 5-byte encoding of the error pattern for one/two errors per half.
- **RS**: Reed–Solomon code.
- **Syndrome**: the parity-check result; zero means the word is a codeword.
- **t**: correctable errors per half; t=2 here.
- **v1/v2/v3/v4**: block versions. v1/v2 split layout; v3 interleaved; v4 adds 24-byte header with kv/epoch/nonce/layout/context.

## Appendix D — Measurement method and caveats

**Environment.** Local WSL, gcc `-O2 -std=c11 -Wall -Wextra -Werror`, native C binaries, synthetic in-memory faults. The project's Makefile detects the local `libisl.so.23` toolchain path and adds `LD_LIBRARY_PATH` only if a plain compile fails; a normal system gcc does not need it. Lean 4.36.0 with core Lean only for the formal proofs.

**What counts as a pass.** For safety properties: no false-clean verify, no silent wrong repair, no accepted forged claim, and every successful repair's own certificate verifies. For capability: exact payload equality and a valid certificate/receipt. For refusal: the block/claim is rejected, not silently accepted. A test that demands repair beyond the algebraic frontier is testing the wrong thing; the frontier test classifies refusals separately.

**Fuzz methodology.** Deterministic seeds, 1–8 arbitrary byte corruptions in the 414-byte block, arbitrary certificate bytes and claims, and both keyed/unkeyed modes. The 100,000-trial fuzz is a safety fuzz, not a repair-rate test; only 32,878 trials were repairable. The 5,000,000-trial fixed-seed and 1,000,000-trial ASan/UBSan runs are documented from the audit. The fresh run re-executes the 100,000-trial fuzz and the 211,140-case exhaustive sweep.

**Exhaustive sweep.** Every single-byte offset and all 255 nonzero values, keyed and unkeyed, plus key-length edges. It classifies repaired / unrecoverable / bad. Offsets 0–4 and 382–413 are derived header/anchor bytes; corruption there is detected, not RS-corrected, so they appear as unrecoverable rather than repaired.

**Timings.** Native `-O2`, tight C loop over the real API, warm cache, 200,000 successful repairs for the repair figure. Per 414-byte block. Not a production throughput claim; run-to-run variance is wider than small implementation differences.

**What the measurements do not cover.** Production durability, write amplification, real media/channel behavior, multi-object containers, encryption/blind repair, key rotation/revocation at production scale, hardware benchmarks, customer willingness to pay, and formal proofs of hash/HMAC security or side-channel resistance. The report labels these gaps rather than filling them with estimates.

**Statistical caution.** The 3-in-one-half 20,000/20,000 result is strong evidence for the tested keyed path, not a proof for all inputs, keys, or distributions. The 4-in-one-half 0/2,000 refusal is consistent with the rate wall, but the implementation should be fuzzed harder before being used as a production refusal guarantee. The 5-in-both-halves 50/50 erasure cell is a budget/sample effect, not a correctness claim.

## Appendix E — Sources and market data

### E.1 Market and industry

- The Business Research Company, *Cloud Storage Global Market Report 2026*: https://www.thebusinessresearchcompany.com/report/cloud-storage-global-market-report — $124B (2025), $150.28B (2026), $327.81B (2030), 21.5% CAGR.
- Global Market Insights, *Decentralized Storage Market Size & Share 2026–2035*: https://www.gminsights.com/industry-analysis/decentralized-storage-market — $762M (2025), $937M (2026), $4.82B (2035), 19.97% CAGR.
- The Business Research Company, *Decentralized Storage Global Market Report 2026*: https://www.thebusinessresearchcompany.com/report/decentralized-storage-market-report — $2.8B (2025), $3.51B (2026), $8.81B (2030), 25.9% CAGR.
- The Business Research Company, *Data Recovery Services Market Report 2026–2030*: https://www.thebusinessresearchcompany.com/report/data-recovery-services-global-market-report — $5.2B (2025), $6.04B (2026), $10.3B (2030), 14.3% CAGR.
- Erasure-coding market estimates (illustrative, scope varies): Market Research Intellect (~$500M 2026 → $1.2B 2033, 10.5%); a 2026 LinkedIn market pulse ($1.52B 2024 → $4.07B 2033, 13.2%); Strategic Market Research ($4.2B 2024, 11.2% to 2030); another report citing $15.53B 2025 → $30.99B 2033. These are not used as a single point estimate.

### E.2 Technical prior art and standards

- US12693792B2, *Generating a trusted rebuilt appended encoded data slice*: https://patents.google.com/patent/US12693792B2/en — slice verification information for trusted rebuild on behalf of another.
- Komodo: Cryptographically-proven Erasure Coding, JOSS 2026: https://joss.theoj.org/papers/10.21105/joss.09791.pdf — proves Reed–Solomon shard validity before decoding.
- Wang, *Beyond unique decoding: topics in error-correcting codes*, CMU-CS-15-136 (2015): https://csd.cmu.edu/sites/default/files/phd-thesis/CMU-CS-15-136.pdf — black-box list-decoding + hashing construction.
- List-GRAND: https://ar5iv.labs.arxiv.org/html/2109.12225 — candidate error patterns and codebook membership.
- A Survey of the Past, Present, and Future of Erasure Coding for Storage Systems (ACM TOS 2026): https://dl.acm.org/doi/10.1145/3708994 and https://www.cse.cuhk.edu.hk/~pclee/www/pubs/tos24ecsurvey.pdf — production deployments and parameters.
- Scality, *Erasure coding layouts: capacity and resilience* (Nov 2026): https://www.scality.com/blog/erasure-coding-layouts — k/m layouts and overhead arithmetic.
- HotShard, *Erasure Coding*: https://hotshard.com/erasure-coding — HDFS/Ceph/Azure/Backblaze/f4 production context.
- Edgepedia, *Erasure coding*: https://www.edgepedia.org/erasure-coding — HDFS/Ceph policy details and repair trade-offs.

### E.3 Project documents

- `/home/sudosudo/h86-v2/README.md` — product description, measured results, prior art, limitations.
- `/home/sudosudo/h86-v2/AUDIT.md` — claims audit, fixes, spikes 008–017, exhaustive audits.
- `/home/sudosudo/h86-v2/THREAT_MODEL.md` — adversary classes, assumptions, expert-panel disposition, scope boundaries.
- `/home/sudosudo/h86-v2/SYSTEM_PATH.md` — Layer A→E system path and investability bar.
- `/home/sudosudo/h86-v2/formal/H86v2Proofs.lean` — Lean proofs.
- `/home/sudosudo/h86-v2/tests/` and `/home/sudosudo/h86-v2/selftest/` — test harnesses and results.
- `/home/sudosudo/h86-v2/helixguard/` — product CLI and acceptance test.

### E.4 How to read the market numbers

The market figures are published estimates with different scopes and vintages. They are context, not a forecast. The bottom-up worksheets are planning assumptions. The only demand evidence that matters for the next round is a design-partner pilot with a measured outcome and a price the buyer will pay.

## Appendix F — Limitations, data room, and what is not included

### F.1 Limitations

- Single 364-byte payload; no object/container/chunking or whole-file recovery.
- No encryption or blind repair in the current tree; v4 adds context, not confidentiality.
- v1/v2/v3 lack freshness/tenant binding; v4 is the secure format. Migration is required.
- 3-in-one-half repair is empirical/keyed; 4-in-one-half is impossible; 5-byte bursts and frame shifts are not handled.
- Unkeyed mode is a checksum, not authentication. Do not use it against a malicious rewriter.
- The Lean model does not formalize hash security, concrete GF(256) distance, side channels, or compiler correctness.
- The benchmarks are per-block synthetic software numbers, not production durability or throughput.

### F.2 Data room (planned/available)

- Clean tagged release and build script.
- Full test report: `make test`, `make formal`, `make helixguard-test`, v4/fuzz/deep/frontier outputs.
- `AUDIT.md`, `THREAT_MODEL.md`, `SYSTEM_PATH.md`, spike notes, and the Lean source.
- External audit summary (to be obtained; not yet in the tree).
- Pilot logs and unit economics (to be collected; not yet available).
- Key management/rotation design (to be specified; not yet implemented).

### F.3 What is not included

- The full QMinSky OS browser desktop, SVL kernels, or the qsim/QNN work; this report is scoped to H86v2.
- Signed keys, customer data, pricing commitments, or pilot claims.
- Compiled binaries in the data room; the source and build scripts are provided, and the package builds from source.
- A claim of production certification, security certification, or regulatory approval.

### F.4 Closing note

The most useful thing about this project is not a new code. It is a small, honest, heavily tested implementation of a known property, with a measured frontier that refuses where it should, a context-binding format that closes replay/tenant gaps, and a product-shaped verifier that a third party can run without trusting the decoder. The next step is to add encryption and blind repair, close the audit, and get a paid pilot. If those happen, the component becomes a system. If they do not, the project remains a high-quality open-source reference and a credible technical foundation.