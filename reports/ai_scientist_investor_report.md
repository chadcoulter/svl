<div class="memo" markdown>

## 00. Investor memo at a glance

**The AI Scientist is a verification-first research harness, not an LLM agent and not a hardware result.** It is a 65-file Python build (v6.2.0) that runs a multi-agent collective over a simulated photonic Minsky register machine and, when a hypothesis carries a formal object, checks it with an exact three-method verifier. Its strongest result is finite and exact: **4,096 valid 3×3 two-qubit Pauli squares, 720 Kochen–Specker contradictions, 186 inequivalent row/column orbits**; **52 orbits** under the full projective two-qubit Clifford group; and **8,864 orbits** under the signed full group. The wired exact path turns the harness's own loop into a generator/verifier pair: **183 candidates, 20 genuine KS contradictions, 163 noncontextual rejects, 0 verifier-method disagreements**. A Lean 4.36 proof formalizes the two-qubit context-size theorem: 15 three-observable contexts, 12 multiplying to +I and 3 to −I, and no four distinct non-zero pairwise-commuting Paulis.

**Problem.** AI research agents propose hypotheses and score them with loose SAT, LLM, or self-report checks. The generic path is easy to make vacuous: v5's audit found a hardcoded, hypothesis-independent SAT claim that accepted unsound formulas, a photonic layer whose outputs were discarded, a generator that emitted rephrasings, and a `run_collective` entry point that crashed. That is the default failure mode of an "AI scientist": a confident loop with no per-claim gate. The build's own audit (`DISCOVERY_v5_verification_vacuous.md`) is the reason v6.2 exists.

**Solution.** v6.2 separates the exact domain from the generic loop. The exact path uses a real generator — distinct 3×3 Pauli squares, deduplicated under row/column permutation — and a verifier with brute force over 2^9 as authority, a proved `prod6` criterion, and Z3, requiring 3/3 agreement. Text or unformalized claims fail closed (`unverified`, score 0.0) instead of being scored as support. The generic path is repaired to validity semantics: sound properties are verified, unsound properties are rejected with a countermodel, and a hypothesis with no formal property is not claimed as verified. The package also contains the two-qubit censuses (311 local unsigned orbits; 52 full projective orbits; 8,864 signed full orbits), a closed-form `f` predictor verified on 311/311 oids, and the Lean context proof.

**Measured.** Fresh `smoke_test.py --full` on 2026-12-10: all 65 Python files compile; every gate passes, including the wired 40-campaign (40 generated / 40 verified / 6 KS / 34 rejected / 0 disagreements), the repaired v5 validity path, `predict_f` (311 oids / 0 mismatches), census verification (311 oids / 44,032 rows / 0 failed), the v3 edge suite (8/8), full census regeneration byte-identical, the signed full census (8,864 orbits), and the full projective Clifford census (52 orbits / 720 KS in one orbit). Lean compiles and prints 12 / 3 / 15 / true / 16. Fresh `wired_exact.py --n 183`: **183 generated / 183 verified / 20 KS / 163 rejected / 0 disagreements**, matching the recorded campaign. Fresh exploration runs: in the structured regime, photonic selection found **12.949 ± 0.098** verified hypotheses per 20 experiments versus **10.247 ± 0.353** for round-robin (+2.760 ± 0.363) and **10.012 ± 0.110** for no-update (+2.895 ± 0.141); in the uniform regime the gap was **−0.005 ± 0.140**. The end-to-end integration run showed **+2.22 ± 0.27** versus round-robin and **+2.26 ± 0.28** versus no-update in the structured regime, and **+0.15 ± 0.27** in the uniform regime. These are selection experiments in constructed structured/i.i.d. hypothesis spaces, not hardware results and not open-hypothesis discoveries.

**Market and business.** Published AI-for-science market estimates vary by an order of magnitude depending on scope, so they are context, not a forecast. The largest estimates put AI for scientific discovery at **$5.85B in 2026 growing to $34.78B by 2035 (21.9% CAGR)**; others put it at **$4–6B in 2026 growing to $51–77B by 2036 (29% CAGR)**; the narrower agentic-AI slice is **$0.4B in 2026 growing to $2.4B by 2030 (56.5%)**. Quantum computing software is roughly **$0.78B in 2026 growing to $1.68B by 2030 (21.2%)** at one research house, or **$1.25B in 2026 growing to $2.51B by 2030 (18.5%)** at another. The direct beachhead is not a consumer AI assistant; it is verification infrastructure for autonomous research: formal-language translation, exact checkers, audit, reproducible releases, and support. A bottom-up planning worksheet — not a forecast — gives **2,000 relevant teams × $5,000/year = $10M serviceable annual revenue**, with 1% equal to $100k ARR. The proposed ask is a **$1.5M seed**, 45% engineering/product, 25% audit/independent review, 20% design partners/pilots, and 10% distribution/operations. **Team: founders Robert Garrison and Chad Coulter.** The current team is the two founders; no other roles or bios are claimed.

**What would make this investable.** A named lab or industry use case where the exact gate is used; an NL-to-formal pipeline that passes an adversarial gold set with 0 false accepts; a fixed collective crash with a regression test; a clean tagged release and external audit; a paid pilot with a measurable outcome; and a repeat-use path. Without those, this is a strong research artifact and a credible verification component, not yet a company.

**What is new / what is not.** New: wiring a real generator and a three-method exact verifier into the harness loop; the finite census reproduction and the Lean formalization; the negative-result audit that found and exposed the vacuous generic path. Not new: Mermin–Peres squares, the Kochen–Specker theorem, the projective two-qubit Clifford group Sp(4,2), SAT/Z3, or Lean as a proof assistant. The contribution is implementation, measurement, and workflow — not a new physics theorem.

</div>

<div class="page-break"></div>

## 1. Executive summary

The AI Scientist is a research harness with a strong exact core and a weak generic layer. The exact core is real, finite, and reproducible: a 3×3 two-qubit Pauli square is a concrete combinatorial object; its six row/column line-product equations either admit a global ±1 assignment or do not. The build enumerates the complete valid space (4,096 squares), classifies the 720 contradictions, and compares three independent methods. The wired path puts that generator/verifier pair inside the harness's own loop, so the discovery result is not a standalone script: the same `run_cycle` / `_run_experiment` / `_update_hypothesis` machinery records confidence, evidence, lemmas, and the final summary.

The generic layer is where the "AI scientist" label is weakest. The v5 audit found that the default SMT claim was hardcoded and always satisfiable, that the photonic operations were called but their outputs discarded, and that generated hypotheses were rephrasings of the seed. The repaired v5 path fixes the verification semantics — validity, not SAT — and fails closed when no formal property is attached. But it does not add natural-language understanding or open-ended ideation. The multi-agent collective is also not clean: the v3 collective runs, but a 4×25 test on `2+2=4` and `1+1=3` produced rephrasings and conjunctions and marked both seeds as supported; the v5 `run_collective` crashes in `_cross_pollinate` because `Hypothesis` has no `causal_dag` attribute. Those are defects, not features, and the report treats them as such.

The measured value is therefore narrow but defensible. The exact path has no known soundness gap on its finite domain: 4,096/4,096 brute-force/analytic and brute-force/Z3 agreements, 720 KS contradictions, 186 inequivalent orbits, 0 method disagreements in the 183-candidate wired campaign, and a Lean proof of the context-size theorem. The generic path has measured failure modes: it is a rephraser, it can accept false claims when the property is unformalized, and the collective entry point is broken. The exploration experiments show a real causal effect — learning from verification outcomes beats no-update by ~2.3–2.9 verified hypotheses per 20 — but only in a constructed structured regime; the uniform null is flat. That is the honest boundary: the mechanism exploits structure, it does not create it.

The investment case should be stated at that boundary. This is a research infrastructure / verification component with a reproducible exact core and a clear path to an NL-to-formal interface. It is not yet a general autonomous scientist, a photonic hardware product, or a company with a paid customer. The seed is proposed to buy the missing product-grade pieces: fix the collective, build the formal-language pipeline, get an external audit, run design-partner pilots, and produce a clean tagged release. The strongest diligence signal is not a headline discovery; it is the team's willingness to document and reproduce its own failures.

<div class="chart">
  <div class="chart-title">What is exact, what is simulated, and what is missing</div>
  <table class="chart-table">
    <tr><th>Exact finite classification</th><td><div class="bar" style="width:100%">4,096 squares / 720 KS / 186 orbits; 52 full orbits; 8,864 signed full orbits</div></td></tr>
    <tr><th>Exact three-method verification</th><td><div class="bar" style="width:100%">brute force / analytic / Z3 agree; 0 disagreements in the 183-campaign</div></td></tr>
    <tr><th>Lean formalization</th><td><div class="bar" style="width:100%">12 +I / 3 −I / 15 contexts; no four non-zero commuting Paulis</div></td></tr>
    <tr><th>Photonic layer</th><td><div class="bar" style="width:58%">simulated; used for selection experiments; not hardware</div></td></tr>
    <tr><th>Generic ideation</th><td><div class="bar" style="width:18%">template/rephrasing; measured as non-novel</div></td></tr>
    <tr><th>NL claim verification</th><td><div class="bar" style="width:0%">not implemented; fails closed without a formal property</div></td></tr>
    <tr><th>Multi-agent collective (v5 entry point)</th><td><div class="bar" style="width:0%">crashes in _cross_pollinate; v3 collective is vacuous</div></td></tr>
  </table>
  <div class="chart-note">Exact means the finite check and the enumeration are reproducible and independently cross-checked. It does not mean the scientific claim is new, the system is hardware, or the generic loop produces novel research ideas.</div>
</div>

## 2. What the system is

### 2.1 The name and the substrate

The build is called the Photonic Q-Minsky AI Scientist because its control loop is modeled on a quantum Minsky register machine with photonic gates: Q-Seeding probabilistic branching, DEC-JZ decrement-and-branch-on-zero, and a phase-based scratchpad. The important qualifier is that the current build **simulates** those tools deterministically in Python. It does not run on photonic hardware, and it does not claim to. The README says this plainly: the code simulates the photonic toolset; real photonic hardware is not implemented here.

The substrate is a finite-state register machine with 16 levels, 2 control bits, a phase, and a decoherence factor. The Q-Minsky interface implements register increment, decrement/branch, cosine-squared branch probabilities, adaptive Q-Seeding, counterfactual seeding, and a noise model. Those primitives are useful for a controlled exploration experiment, but in the default experiment loop their return values are not the source of the verdict. The verdict comes from the verifier. This separation is the design principle of v6.2: the photonic layer can decide *which* candidate to try next; it cannot decide *whether* a candidate is true.

### 2.2 The loop: generate, select, verify, update

The scientist loop has four stages:

1. **Generate.** A domain prompt engine produces hypothesis statements from fixed templates. The Mermin path uses a real generator of 3×3 Pauli squares. The generic path uses template combinations and, in the collective, "Generalizing:"/lemma/extension scaffolding.
2. **Select.** A budget chooses which candidate to test next. The photonic selector uses Thompson sampling over phase regions and updates on the verification outcome. `photonic_no_update`, `round_robin`, and `random` are baselines.
3. **Verify.** A candidate with a formal property or a domain verifier is checked. A text hypothesis with no formal property fails closed. The generic path uses Z3 validity semantics; the exact path uses brute force, the analytic `prod6` criterion, and Z3 with brute-force authority.
4. **Update.** A verified candidate increases confidence and adds a lemma; a rejected candidate decreases confidence; an unverified/no-property candidate is recorded as unverified, not as support. The harness tracks Pareto scores, coherence, evidence lists, and a lemma library.

The loop is deterministic for a fixed seed. That is necessary but not sufficient: determinism says nothing about novelty or truth. The validation gates in the skill and this report therefore inspect the generated text, the seed's own evidence, and the aggregate.

### 2.3 The exact domain: 3×3 two-qubit Pauli squares

A candidate is a 3×3 array of two-qubit Pauli operators from the 16 pairs `I, X, Y, Z ⊗ I, X, Y, Z`. The rows and columns must each be commuting triples whose product is ±I. The hypothesis is: "this square is a Kochen–Specker noncontextuality contradiction," meaning the six line-product equations admit no global ±1 assignment. A SAT witness is a 9-bit assignment; a contradiction is UNSAT.

The complete enumeration contains **4,096 valid squares**, of which **720 are KS contradictions** and **3,376 are noncontextual**. Under row/column permutation there are **186 inequivalent orbits**. The standard Mermin square is among the contradictions; a known SAT square provides a witness. The analytic criterion is simple: multiplying the six line equations gives `(product of all nine values)^2 = +1` on the left and the product of the six line signs on the right, so the system is UNSAT exactly when that product is −1. Brute force, Z3, and the analytic criterion agree on all 4,096 squares in the self-test.

The exact path is not a heuristic search over a sample. It is a classification of the full valid space, plus a wired campaign that samples candidates and verifies them. The distinction matters: a high discovery rate on a biased sample is not a census, and the report labels the wired campaign as a campaign, not a census.

### 2.4 The exact path: generator, verifier, and authority

`exact_generator.py` builds distinct squares from valid rows, checks that the columns are valid, and deduplicates under row/column permutation. `generate_from_space` samples from the complete enumeration; `generate_batch` uses random construction and dedup. `exact_verifier.py` has three methods:

- **Brute force** over all 2^9 ±1 assignments, with a witness for SAT. This is the ground truth and the authority.
- **Analytic** `prod6 == -1` ⇒ UNSAT, else SAT. This is a proved criterion, not a heuristic.
- **Z3** real SAT solve of the parity constraints.

`decide` requires all three to agree. If they disagree, the result is flagged and the wired run counts a method disagreement. In the self-test, brute force agrees with analytic and Z3 on **4,096/4,096** squares; there are **720** KS contradictions and **186** inequivalent orbits. The canonical Mermin square is UNSAT with all three methods; a SAT square returns a witness.

The wired subclass, `WiredExactScientist`, replaces the generator and verifier for hypotheses that carry an `exact` payload. It still uses the harness's normal cycle loop, so the result is measured through the same confidence/evidence/lemma/summary machinery. The 40-campaign and the 183-campaign both report 0 method disagreements. The longer recorded campaigns (177–183 candidates) each found 20 KS contradictions and rejected the rest, also with 0 disagreements. The fast 40-campaign found 6 KS and 34 noncontextual rejects; the 183-campaign found 20 and 163. The difference is sampling, not a change in the verifier.

### 2.5 The generic path: templates, SMT validity, and fail-closed behavior

The generic path is a template engine plus an SMT encoder. The template engine is domain-specific but fixed: it fills placeholders with a finite option list. It is not an LLM and it does not parse natural language. The SMT encoder builds a claim from the hypothesis's formal `property_system` and `property_vars`. The repaired v5 path checks **validity**: the system implies the property for all assignments, i.e. the negation is UNSAT. A SAT result on the property alone is not evidence that the property holds; that was the v5 bug.

The repair is visible in `demo_repaired_verification.py`:

| Case | Old SAT-as-verification | New validity check |
|---|---|---|
| `x -> x` | verified | valid / verified |
| `(x & y) -> x` | verified | valid / verified |
| `x -> p` (unsound) | **verified (bug)** | invalid / rejected with countermodel `x=True, p=False` |
| `() -> p` (unsound) | **verified (bug)** | invalid / rejected with countermodel |
| no formal property | unverified | unverified / score 0.0 |

The end-to-end demo runs 5 cycles: 2 verified, 2 rejected with countermodels, 1 no-property unverified. The old path accepted the unsound `x -> p` and `() -> p`; the new path rejects them. That is the core correction. It does not make natural-language claims verifiable: a hypothesis must supply a formal property, or a separate formalization step must produce one. Without that, the correct behavior is to refuse, not to score.

### 2.6 The collective: four agents, shared knowledge, and a crash

`QMinskyCollective` creates four agents with different seeds, runs each for a number of cycles, syncs their public knowledge, shares causal signatures, and merges Pareto frontiers. The intended design is a shared scratchpad and lemma library with cross-pollination. In the current v5 build, `_cross_pollinate` assumes every `Hypothesis` has a `causal_dag` attribute. The dataclass does not define it. The result is an `AttributeError: 'Hypothesis' object has no attribute 'causal_dag'` whenever `run_collective` reaches the cross-pollination step, with or without a seed hypothesis. That is a real defect in the documented multi-agent entry point. The v3 collective has the attribute and runs, but its generated hypotheses are rephrasings/conjunctions and its outcomes are not truth-tracking.

The practical consequence: the exact path is usable through the wired subclass and the v5 Mermin CLI; the generic collective entry point is not yet usable in v5. The report does not present the collective as a working product feature. The fix is small — use `getattr(hyp, "causal_dag", None)` and add a regression test — but it should be made and tested, not assumed.

### 2.7 The census and the Lean proof

The census work classifies the same 4,096 squares under several groups:

- **Local unsigned Cliffords (S3 × S3, order 36):** 311 orbits; sizes 1, 3, 9, 36. The `f` invariant (number of signed 576-orbits per unsigned oid) has distribution 1:1, 2:45, 4:245, 16:20; the 20 KS oids are the `f=16` faithful case.
- **Local × SWAP signed (order 1,152):** 26,432 signed 1,152-orbits; 51 self-SWAP oids and 260 pair oids. The 20 KS oids yield 640 signed 576-orbits and 320 signed 1,152-orbits (368,640 KS squares = 720 × 512).
- **Full projective two-qubit Clifford (Sp(4,2), order 720):** 52 orbits on the 4,096 squares: 1 fixed point, 15 of size 15, 35 of size 90, and 1 of size 720. The 720 KS squares are a single full orbit; the 3,376 non-KS squares are 1 + 15×15 + 35×90. Every full orbit is homogeneous in `f`, and the local-size composition is uniform within each `f` class. The 20 local KS classes merge into the one full KS orbit.
- **Signed full two-qubit Clifford (order 11,520):** 8,864 orbits on the 2,097,152 signed squares. Size distribution: 512 of size 1, 3,840 of size 30, 4,480 of size 360, and 32 of size 11,520. The 32 large orbits are the KS full orbits; each contains 10 of the 320 signed 1,152-orbits. The non-KS squares are 1,728,512; the KS squares are 368,640; the sum is 2,097,152.

The `f` closed form is `f = |Stab| / |ker χ| = 2^rank`, where `χ` is the sign character on the stabilizer. `predict_f.py` predicts `f` from the 9-cell representative alone, without enumerating the 512 masks, and checks 311/311 oids with 0 mismatches. The census scripts also include a one-edge DSU diagnostic: the naive one-edge implementation produces 8,896 components, including 4,608 and 6,912 pieces that split the 32 KS full orbits; the exact all-group-elements census produces 8,864 orbits of size 11,520. The diagnostic is a useful warning that a one-edge union is under-connected.

The Lean 4 file `lean/MerminContexts.lean` is self-contained (Lean 4.36.0, standard library only, no mathlib). It encodes the 16 two-qubit Paulis, the product law with the phase correction, commutation, and the 15 canonical three-observable contexts. It proves `countPosCanon_eq` (12), `countNegCanon_eq` (3), `countContexts_eq` (15), `mem_allPaulis` (16), and the universal bound `no_four_nonzero`: no four distinct non-zero pairwise-commuting Paulis. Running `lean MerminContexts.lean` exits 0 and prints 12 / 3 / 15 / true / 16. This is a finite computation, not a general n-qubit theorem, and it does not formalize the 8,864-orbit census.

### 2.8 What the system is not

It is not a photonic experiment. It is not an LLM. It does not understand natural-language research questions. It does not generate novel hypotheses in the generic path; the template engine and the collective scaffolding produce rephrasings, conjunctions, and lemma-like variants. It does not verify a claim without a formal property or a domain-specific verifier. It does not prove a general n-qubit contextuality theorem. It does not provide a production service, a hardware interface, or a customer support system. It is a deterministic research artifact with a strong finite-domain core and a measured list of missing pieces.

</div>

<div class="page-break"></div>

## 3. Why it could matter

### 3.1 The verification gap in AI research agents

Autonomous research systems are moving from literature synthesis to hypothesis generation, experiment design, and analysis. The public evidence is mixed: some systems produce useful drafts and workflow automation, while most outputs are not independently checkable. A 2026 industry scan of arXiv and GitHub repositories found verification discussed in about 60% of papers but present in only 5.8% of repositories. That is an industry observation, not a peer-reviewed measurement, but it points at the same gap this build targets: the pipeline exists; the control layer often does not.

For a research team, the cost of a false positive is not just a bad claim. It is a wasted experiment, a retracted result, a reviewer's suspicion, or a publication that cannot be reproduced. A cheap, exact check on a well-formed claim can be more valuable than a more fluent generation step. The AI Scientist's strongest use is therefore not "autonomously discover everything"; it is "give the researcher a gate that says this particular formal claim is true, false, or unverified, and stop there."

### 3.2 Reproducibility and audit

The build is designed to be reproducible: fixed seeds, deterministic simulations, exact enumerations, generated census CSVs, and a Lean proof. The acceptance gate regenerates the census and compares it byte-for-byte; the wired campaign reports method disagreements; the formal demos show old-versus-new behavior. Those are the right properties for a research artifact. They are also the right properties for a service: a customer should be able to rerun the check and get the same verdict, with a hash and a log.

The current build is not a service. It has no API, no tenancy, no audit log format, no deployment, and no support model. The report treats reproducibility as a technical property, not a commercial one. The commercial step is to wrap the exact gate and the formal-language interface in a usable workflow.

### 3.3 A useful classification tool for contextuality and Clifford structure

The finite census is not just a benchmark. It classifies the 4,096 valid Mermin–Peres squares under local, local×SWAP, full projective, and signed full Clifford groups. It shows that the 20 local KS classes merge into one full KS orbit, that the full group has four homogeneous-space types with multiplicities 1/15/35/1, and that the signed full group has 32 KS orbits of size 11,520. Those are concrete results for anyone studying two-qubit contextuality, Clifford orbits, or the structure of the Mermin–Peres space. The Lean proof formalizes the 12/3/15 context counts and the no-four-nonzero bound. This is a legitimate contribution to a narrow mathematical/tooling audience, even though it is not a new physical law.

### 3.4 Buyer scenarios

| Scenario | Why the build fits | What must be true |
|---|---|---|
| Academic lab testing a contextuality/Clifford claim | Exact enumeration, independent verifiers, census CSVs, Lean proof | A formal statement and a reproducible workflow; users who value the finite classification |
| AI/automated-research team that wants a gate on formal claims | Wired exact path, fail-closed behavior, deterministic seeds | An NL-to-formal interface; a gold set; a product API; maintenance |
| Quantum-information / materials / biology group comparing hypotheses | Domain-specific verifiers; exact checks; lemma library | A formalization step for their domain; a support model; a reason to pay |
| Funder or program office auditing AI-for-science outputs | Reproducible reports, hashes, method agreement, audit trail | Procurement/security review; a service boundary; a cost model |
| Educator teaching Mermin/KS/Clifford | Deterministic, inspectable, no hardware; Lean and census artifacts | Classroom integration; documentation; assessment use cases |

The common requirement is a formal object. A researcher who can state the claim in a formal language can use the exact gate today. A researcher who cannot must first get a formalization tool or a human formalization step. That is the product wedge and the biggest gap.

### 3.5 Why now

Three things are converging. First, AI research agents are being adopted faster than the verification layer that would make their outputs trustworthy; the scan's 60% vs 5.8% gap is a rough signal. Second, formal verification and SAT/SMT tooling are mature and accessible; Z3, Lean 4, and exact finite enumeration are not exotic. Third, the exact two-qubit case is small enough to classify completely, which makes it a credible beachhead: a domain where the build can prove completeness and demonstrate the gate before attempting larger, open-ended domains. The risk is that the market for "verification infrastructure" is buyers-driven and slow; the build must find a named workflow, not just a technically interesting core.

</div>

<div class="page-break"></div>

## 4. Architecture and the design case

### 4.1 Code map

| Area | Files | Role |
|---|---|---|
| Scientist harness | `photonic_qminsky_ai_scientist_v5.py` | Loop, hypotheses, evidence, lemmas, collective, SMT encoder, CLI |
| Prior lineage | `photonic_qminsky_ai_scientist_v3.py`, `v2_enhanced/`, `v1_original/` | Older builds and tests; the edge suite runs against v3 |
| Exact generator/verifier | `exact_generator.py`, `exact_verifier.py`, `discover_mermin_enum.py`, `quantum_verify.py` | Complete square enumeration, distinct generation, brute force/analytic/Z3 |
| Wired exact path | `wired_exact.py` | `WiredExactScientist` subclass; opt-in exact generator/verifier inside the harness loop |
| Census | `full_clifford_census.py`, `full_signed_census.py`, `full_signed_clifford_census.py`, `predict_f.py`, `verify_census.py`, `partition_verify.py`, `local_equiv.py`, `full_orbit_census.c` | Local/full/signed orbit classification, `f` predictor, CSV verification, C helper |
| Formal proof | `lean/MerminContexts.lean`, `lean/README.md`, `lean/lean-toolchain` | Lean 4.36 finite proof of the context-size theorem |
| Repair records | `REPAIR_verification.md`, `DISCOVERY_v5_verification_vacuous.md`, `verification_fixed.py`, `demo_repaired_verification.py` | The vacuous-path audit, the validity repair, and the old/new contrast |
| Exploration | `photonic_exploration_experiment.py`, `photonic_integration_experiment.py`, `PHOTONIC_EXPLORATION_FINDINGS.md` | Selection experiments with structured/uniform regimes |
| Domain generalization | `test_generalizability.py`, `test_kcbs.py`, `test_parity_generalization.py` | 5-cycle parity, CHSH boundary, KCBS, six-context parity sets |
| Acceptance | `smoke_test.py`, `test_edge_cases.py`, `WIRED_EXACT_REPORT.json` | Package gate, v3 edge cases, wired campaign record |
| Literature campaign | `research_campaign/` | Root statement, collection protocol, source registry, pass summaries/extractions, dead-route ledger |

The package root has 77 files; `MANIFEST.sha256` has 164 lines. The manifest is the shipped inventory; it is not a claim that every file is load-bearing. The exact path, the census, the Lean proof, the repair records, and the acceptance gate are the load-bearing set.

### 4.2 The exact verifier: why brute force is authority

Brute force over 2^9 is simple, exhaustive, and independent of the analytic criterion and Z3. It is also fast for this domain: 512 assignments per square, 4,096 squares in the self-test. The analytic `prod6` criterion is proved by multiplying the six line equations; it is a second, structural check. Z3 is a third, independent SAT solver. Requiring all three to agree is a strong guard against a bug in any one method, but it is not a proof that the formal model matches the scientific claim. The model must be stated correctly: nine cells, six lines, commuting triples, ±1 values, no global assignment. The report treats the exact path as exact *for that model*, not as a general meaning-preserving verifier for English.

The wired campaign's `methods_agree` flag is the practical guard. A disagreement would be a hard error in the exact path. In the 183-campaign there were 0 disagreements; in the recorded campaigns, 0. The self-test's `all_ok` requires 4,096/4,096 brute/analytic and brute/Z3, the canonical Mermin UNSAT, and a SAT witness with agreement.

### 4.3 The generator: distinct objects, not rephrasings

The exact generator's value is that it produces combinatorial objects with a canonical signature. `generate_batch` samples valid rows, checks columns, and deduplicates under row/column permutation. `generate_from_space` enumerates the complete valid space and shuffles. The wired run uses `generate_batch` for the campaign; the self-test uses the full enumeration. The distinction between "40 candidates generated" and "40 inequivalent objects" is handled by the dedup/canonicalization. The report should not claim the wired campaign is a census: it is a campaign over a sampled candidate set. The census scripts are the completeness claims.

The generic generator is different in kind. It produces text. The skill's novelty gate is the right test: if the generated statements are the seed with "Generalizing:" prefixes, or conjunctions/lemma scaffolding, they are not novel ideas. The v3 collective test shows exactly that. The exact generator is not a language model; it is a finite-domain enumerator. That is a feature for the exact path and a limitation for the "AI scientist" narrative.

### 4.4 The harness loop and the wired subclass

`WiredExactScientist` subclasses `PhotonicQMinskyAIScientistV5`. It clears the state, builds wired hypotheses with `exact` payloads, and runs the normal `run_cycle` loop. The result records `protocol: exact_ks_verification`, the three method verdicts, `prod6`, the witness, and the hypothesis id. The harness's usual confidence/evidence/lemma updates still apply. This is the right pattern: opt-in per hypothesis, fallback to the generic path, no silent substitution. The fallback is fail-closed: a non-exact hypothesis without a formal property is unverified, not verified.

The subclass's `run` uses `min(mc, n)` cycles, so the campaign length is bounded by the number of candidates. The 183-campaign runs 183 cycles; the 40-campaign runs 40. The recorded campaigns show 20 KS discoveries each; the fast 40-campaign shows 6. The difference is the sampling distribution, not a change in the acceptance rule.

### 4.5 The verification repair: validity, not SAT

The v5 bug was semantic, not a Z3 bug. The old code treated `sat(claim)` as "verified." For a universal property, that is wrong: a satisfiable constraint can be satisfied by some assignment while the property fails under another. The repair checks `system -> property` for validity by requiring the negation to be UNSAT, after first checking that the system is satisfiable. If the system is unsatisfiable, the implication is vacuously true and is not a proof; the checker returns `inconsistent_system`. If no formal property is attached, it returns `unverified` with score 0.0.

The demo makes the contrast explicit: the old path verified `x -> p` and `() -> p`; the new path rejects them with countermodels. The new path verifies `x -> x` and `(x & y) -> x`. This is a small, high-value fix: it turns a checker that could not reject unsound claims into one that can. It still does not solve natural-language formalization. The report should say that clearly.

### 4.6 The photonic layer: selection, not semantics

The photonic interface is a simulated register machine. It implements Q-Seeding, adaptive Q-Seeding, counterfactual seeding, register increment/decrement, and a noise/decoherence model. The exploration experiments use the real `AdaptiveQSeeding` (Thompson sampling over 16 phase regions) as the selector, and they feed the verification outcome back into it. The photonic layer's measured contribution is in *which* candidate is tried next: in the structured regime, learning from outcomes beats no-update and uniform baselines; in the uniform regime, it does not. That is a real causal result for the selection policy, under a constructed hypothesis distribution.

It is not a source of truth. The experiment verdict comes from the verifier. The v5 audit found that the photonic outputs were discarded in the old experiment loop; v6.2's experiments are specifically about selection, not about making the photonic layer semantically load-bearing. The report should not claim photonic speedup or hardware advantage. The claim is narrower: a Thompson-sampling selection policy over a structured space can improve verified-hypothesis yield.

### 4.7 The census design: group orders, orbits, and the one-edge trap

The census is a sequence of increasingly large groups:

- 576 local signed Cliffords (24×24) act on the 16 signed Pauli pairs; the unsigned local group is 36.
- Adding SWAP gives the 1,152 local×SWAP signed group.
- Adding CNOT gives the full signed group of order 11,520; the projective unsigned full group is Sp(4,2) of order 720.

The census builds the valid squares, applies each group, unions orbits, and checks the partition identity: every square is assigned exactly once, and the orbit sizes sum to the space size. The signed census has 2,097,152 signed squares (4,096 × 512 signings). The full signed census has 8,864 orbits. The one-edge DSU is a useful negative control: it produces 8,896 components with 4,608/6,912 pieces that split the 32 KS orbits, which is the signature of under-connection. The exact census applies all 11,520 group elements to each representative and unions the resulting 1,152-orbits, producing 32 orbits of size 11,520.

The `f` invariant is the number of signed 576-orbits per unsigned oid. The closed form `f = |Stab| / |ker χ|` is verified on 311/311 oids. The census CSV is the shipped artifact; `verify_census.py` rebuilds and checks every oid, and `smoke_test.py --full` regenerates it byte-for-byte. That is a strong reproducibility claim for a finite classification.

### 4.8 Design choices and their costs

- **Exact over general.** The Mermin path is finite and exactly checkable; the generic path is open-ended but not exactly checkable without formalization. The build chooses exactness where it can and fail-closed elsewhere. The cost is limited coverage: it is not a general NL scientist.
- **Simulated photonic substrate.** Simulation is deterministic, testable, and cheap; it is not hardware. The cost is that any photonic speed/coherence claim is hypothetical. The experiments measure selection policy, not device performance.
- **Fixed templates.** Templates are transparent and testable; they are not creative. The cost is no open-ended ideation. The exact generator avoids this in the finite domain by enumerating real objects.
- **2-qubit scope.** The census and Lean proof are two-qubit. Three or more qubits is a different and much larger problem. The cost is that the headline "quantum contextuality" result is narrow; the report says so.
- **Optional Lean.** The Lean proof is valuable when Lean is installed; the smoke gate skips compilation if it is absent. The cost is that the proof is not a runtime dependency. The report distinguishes "proof files shipped and compile in this environment" from "Lean is required for every use."
- **Dependencies.** z3 and numpy are required for the exact path; the core degrades with warnings without them. Lean is optional. The report does not claim a dependency-free build.

### 4.9 What is not new

Mermin–Peres squares and the Kochen–Specker theorem are established. The projective two-qubit Clifford group Sp(4,2) and its order 720 are established. SAT/SMT solving, brute-force enumeration, and Lean 4 are established tools. The project's own novelty ledger claims "first autonomous AI scientist whose reasoning loop executes on a quantum Minsky register machine with photonic gates, not an LLM," and a prior-art search found no direct hit. That is a claim about the combination, not a proof of novelty; absence of a search hit is not proof, and the build is a simulation. The defensible claims are the implementation, the finite classifications, the Lean formalization, and the negative-result audit.

</div>

<div class="page-break"></div>

## 5. What was measured

All fresh results in this section were produced on 2026-12-10 in the extracted v6.2.0 package unless labeled "recorded." The build is a working tree, not a tagged release.

### 5.1 The acceptance gate

`python3 smoke_test.py --full` exits 0. It compiles 65 Python files and runs the wired self-test, the 40-campaign, the repaired v5 validity path, the Lean proof, the claim1 merge/homomorphism verifiers, `predict_f`, `verify_census`, the v3 edge suite, the full census regeneration and byte comparison, the signed full census, and the full projective Clifford census. Key results:

| Check | Result |
|---|---|
| Compile all Python | 65 files, 0 errors |
| Wired self-test | 4,096 valid squares; 4,096/4,096 brute/analytic; 4,096/4,096 brute/Z3; 720 KS; 186 orbits; Mermin UNSAT; SAT witness; all_ok |
| Wired 40-campaign | 40 generated / 40 verified / 6 KS / 34 rejected / 0 disagreements |
| v5 validity path | sound verified; unsound rejected with countermodel; no-property fails closed |
| Lean proof | files present; compiles; 12/3/15 counts; `Pauli.no_four_nonzero` present |
| claim1 merge | 29/29 checks, 0 failed |
| claim1 homomorphism | 11/11 checks, 0 failed |
| `predict_f` | 311 oids, 0 mismatches |
| `verify_census` | 311 oids / 44,032 rows / 0 failed checks |
| v3 edge suite | 8/8 groups, 0 failed |
| Full census regeneration | exits 0; regenerated CSV byte-identical |
| Signed full census | 8,864 orbits; size distribution; 32 KS; canonical Mermin; 8,864 CSV rows |
| Full projective Clifford | 52 orbits; 720 KS in one orbit; 51 non-KS; f classes; partition identity; homogeneous-space structure; 15/35/f=2/f=4 counts |

The gate does not claim that every file is correct or that the generic loop is product-ready. It claims that the shipped checks pass on this tree.

### 5.2 Exact self-test and wired campaigns

The wired self-test is the finite classification:

- 4,096 valid squares.
- Brute force vs analytic: 4,096/4,096.
- Brute force vs Z3: 4,096/4,096.
- KS contradictions: 720.
- Inequivalent orbits: 186.
- Mermin–Peers verdict: UNSAT; all three methods agree.
- SAT example: SAT; all three agree; witness present.
- `all_ok: true`.

Fresh wired campaigns:

| Campaign | Generated | Verified | KS discoveries | Noncontextual rejected | Disagreements |
|---|---:|---:|---:|---:|---:|
| `--n 40` | 40 | 40 | 6 | 34 | 0 |
| `--n 183` | 183 | 183 | 20 | 163 | 0 |
| Recorded seed 7 | 183 | 183 | 20 | 163 | 0 |
| Recorded seeds 21/99/123 | 181/177/179 | same | 20 | 161/157/159 | 0 |

The 183-campaign is the stronger spot check: it is the same campaign recorded in `WIRED_EXACT_REPORT.json`, reproduced fresh. The 40-campaign is the fast gate. Both are campaigns, not censuses; the full enumeration is the census.

### 5.3 Census and Lean

`verify_census.py` reports 311 oids, 44,032 rows, 0 failed checks. The row-size composition is `(size, f, full_size, self_SWAP) -> #oids`: 1/1/1/True: 1; 3/2/12/False: 30; 9/2/18/True: 15; 9/4/72/False: 210; 36/4/144/True: 35; 36/16/1152/False: 20. The `f × rows` composition is 245 rows of (4, 128), 45 of (2, 256), 20 of (16, 32), and 1 of (1, 512); every oid has 512/f rows.

`predict_f.py` checks 311 oids with 0 mismatches, predicting `f` from the 9-cell representative without enumerating the 512 masks. The full projective Clifford census reports 52 orbits, 720 KS in one orbit, 3,376 non-KS, four homogeneous-space types (1/15/35/1), 15 copies of the Pauli action, 35 copies of the C2^3 action, and the f=2/f=4 counts. The signed full census reports 8,864 orbits, size distribution 512/3,840/4,480/32, 32 KS orbits of size 11,520, 320 signed 1,152-orbits, 368,640 KS squares, 1,728,512 non-KS squares, and the 2,097,152 partition identity.

Lean compiles with exit 0 and prints 12 / 3 / 15 / true / 16, plus the `Pauli.no_four_nonzero` theorem type. The proof is a finite computation over the two-qubit Pauli group. It is not a general n-qubit theorem and it does not formalize the census.

### 5.4 Formal repairs and the v5 validity path

`demo_formal.py` runs 9 claims and gets the expected category for each: 3 proved, 3 refuted, 1 unsatisfiable, 1 satisfiable, 1 `inconsistent_system`. The key negative case is the vacuous-truth bug: an unsatisfiable system with an arbitrary property is not a proof; the new verifier returns `inconsistent_system` instead of `verified`.

`demo_repaired_verification.py` runs 5 cycles and reports 2 verified, 2 unsound rejected with countermodels, and 1 no-property unverified. The contrast block shows the old path accepting `x -> p` and `() -> p` and the new path rejecting them. This is the core repair evidence: the checker can now reject unsound properties, and it fails closed when there is no formal property.

### 5.5 Exploration experiments

Fresh runs of `photonic_exploration_experiment.py` (1,500 trials per regime, budget 20, 16 regions) and `photonic_integration_experiment.py` (300 trials per regime, N=48) give:

| Regime | Strategy | Verified per 20 (experiment 1) | Contrast vs round-robin |
|---|---|---:|---:|
| Structured | photonic_learned | 12.949 ± 0.098 | +2.760 ± 0.363 |
| Structured | photonic_no_update | 10.012 ± 0.110 | −0.192 ± 0.372 |
| Structured | round_robin | 10.247 ± 0.353 | — |
| Structured | random | 10.010 ± 0.107 | not printed |
| Uniform | photonic_learned | 10.091 ± 0.111 | −0.005 ± 0.140 |
| Uniform | photonic_no_update | 10.021 ± 0.109 | +0.019 ± 0.142 |
| Uniform | round_robin | 10.115 ± 0.109 | — |
| Uniform | random | 9.939 ± 0.115 | not printed |

The integration experiment's structured contrasts are photonic vs round-robin **+2.22 ± 0.27**, photonic vs no-update **+2.26 ± 0.28**, and photonic vs random **+2.21 ± 0.28**; the no-update vs round-robin contrast is −0.04 ± 0.27. In the uniform regime, photonic vs round-robin is **+0.15 ± 0.27**, photonic vs no-update **+0.17 ± 0.27**, and photonic vs random **−0.04 ± 0.28**.

Interpretation: the learning update is causally responsible for the structured gain; the sampler alone is not. The uniform null is flat. The mechanism exploits structure; it does not create it. The oracle is much higher (~19.8 in experiment 1), so the policy is far from optimal; the result is "beats uniform exploration," not "solves the search." The structured regime is constructed with phase-clustered validity; whether a real hypothesis space has exploitable structure is an open empirical question. The integration run wires the real Z3 validity check but stubs Lean-proof emission; the Z3 check is not stubbed.

### 5.6 Domain generalization and negative controls

`test_generalizability.py` exits 0. It shows:

- A 5-cycle, 2-regular scenario follows the same parity rule as Mermin when every observable appears exactly twice: product +1 ⇒ SAT, product −1 ⇒ UNSAT.
- The fast `prod6` shortcut fails when an observable appears an odd number of times: `[1,1,-1]` has product −1 but is SAT; `[1,-1,-1]` has product +1 but is UNSAT. The shortcut needs every observable an even number of times; only the full SAT encoding is general.
- CHSH is Bell nonlocality, not a single-system contextuality scenario. The boolean code verifies the local-hidden-variable bound (max 3/4 wins; Tsirelson ≈ 2.828 as an S-value), but CHSH subgames are not jointly measurable contexts in the Mermin sense.
- The project's own encoding reproduces Mermin: column −1 is UNSAT; column +1 is a SAT control with 64 assignments.

`test_kcbs.py` exits 0 and demonstrates the KCBS inequality: five rank-1 projectors from a spin-1 state, exclusivity for next-nearest neighbors, adjacency overlap 0.618034, maximum eigenvalue of the sum 2.236068, quantum value √5, noncontextual bound 2. The quantum value exceeds the noncontextual bound, so the scenario is contextual.

`test_parity_generalization.py` exits 0 and finds 15 commuting product ±I triples of two-qubit Paulis, 10 six-context parity sets with total −1 and even occurrence, all 10 genuinely KS by brute force, all with the (9, (2,2,2,2,2,2,2,2,2)) structure, and the Mermin square among them. This is a useful boundary test: the exact path's logic is not hard-coded to the Mermin square's sign pattern.

### 5.7 The generic-path failure: measured, not assumed

This is the most important negative result in the report. A 4-agent × 25-cycle v3 collective was run on two text hypotheses with the same seed:

- `2+2=4` (known true): the seed's own evidence is 18 supporting / 0 refuting in aggregate (agent 0: 15/0; agents 1–3: 1/0 each). Aggregate experiment outcomes are 52 supporting / 48 refuting (0.52 support).
- `1+1=3` (known false): the seed's own evidence is also 18 supporting / 0 refuting in aggregate (agent 0: 15/0; agents 1–3: 1/0 each). Aggregate experiment outcomes are 97 supporting / 3 refuting (0.97 support).

The falsehood receives 97% aggregate support, while its own seed evidence is 18/0. The generated hypotheses are not new ideas. They are `Generalizing: 2+2=4 ...`, conjunctions such as `(2+2=4) ∧ (Generalizing: ...)`, and lemma/extension scaffolding. The support rate is an artifact of trivially satisfiable sub-hypotheses, not evidence for the seed. This is the disaggregation failure the skill warns about: aggregate support can be 0.97 while the seed itself is unsupported — here, even a false claim receives 18/0 seed evidence.

The v5 `run_collective` entry point crashes before returning a report: `_cross_pollinate` accesses `hyp.causal_dag`, which the `Hypothesis` dataclass does not define. The exception is `AttributeError: 'Hypothesis' object has no attribute 'causal_dag'`. The exact wired path does not use `run_collective`; it runs through `WiredExactScientist.run` and is unaffected. The generic collective is therefore not a working product feature in v5, and the v3 collective is not truth-tracking. Both are defects or limitations, not evidence of discovery.

### 5.8 What was not measured

The following were not measured in this report and should not be inferred:

- Photonic hardware performance, coherence, gate fidelities, or throughput. The photonic layer is simulated.
- Real open-hypothesis discovery. The 10-hypothesis deeptier sweep is in the package; a 9/10 run was documented on 2026-12-02, with the 10th rerun, but the summary was not regenerated. This report does not treat that as a discovery result.
- Natural-language-to-formal translation. There is no NL parser in the shipped path; a text hypothesis without a formal property fails closed.
- Three-or-more-qubit contextuality, larger Clifford groups, or a general n-qubit theorem.
- Production latency, cost per experiment, scale-out, or a paid pilot.
- A customer's willingness to pay. The market numbers are published estimates or planning assumptions, not demand measurements.

</div>

<div class="page-break"></div>

## 6. Comparable systems, prior art, and novelty

### 6.1 Prior art

The mathematical prior art is old and established:

- **Kochen–Specker (1967):** noncontextuality contradictions for finite-dimensional Hilbert spaces.
- **Mermin–Peres (1990):** the 3×3 two-qubit square and the Mermin magic square; the 9-observable KS proof.
- **Clifford groups / Sp(4,2):** the projective two-qubit Clifford group and its orbit structure are standard finite-group material.
- **SAT/SMT:** Z3, brute-force enumeration, and parity constraints are standard.
- **Lean 4:** a dependent-type proof assistant; the 12/3/15 finite computation is a formalization exercise, not a new theorem of physics.
- **Autonomous research agents:** LLM-based systems such as the Sakana AI Scientist, Qiushi Engine, QuOptLab, ASI-Arch, and ADAS are adjacent. They use LLMs or digital search; they are not this build's photonic/Minsky substrate. The name "AI Scientist" is also used by the Sakana project; this build is a separate harness and is not affiliated with it.

The project's own novelty ledger claims first for the combination "reasoning loop on a quantum Minsky register machine with photonic gates, not an LLM." A prior-art search found no direct hit. That is a useful negative result, but it is not proof: search coverage, vocabulary, and the definition of "reasoning loop" affect the answer. The report treats the novelty claim as a hypothesis to be tested with a broader literature review, not as an established fact.

### 6.2 Comparable systems in the portfolio

The workspace contains several systems that share a verification-first design:

| System | What it is | Relationship to the AI Scientist |
|---|---|---|
| QMinSky OS | Browser desktop with 13 apps, scheduler, vault, QNN lab | Shares the verification-first engineering culture; the AI Scientist is a research tool, not an OS app |
| h86v2 | 414-byte Reed–Solomon block with decode-free repair certificate | Shares the audit/negative-result culture; different domain (storage repair) |
| SVL | Self-verifying language compiling to WASM | Shares the "verification is measured, not advertised" thesis; different layer |
| AI Scientist build | Photonic/Minsky research harness with exact Mermin path | The subject of this report |

The AI Scientist is a component, not a platform. It does not replace a language, an OS, or a storage codec. Its value is the exact gate and the reproducible finite classification, which could be embedded in a larger research infrastructure.

### 6.3 Where the AI Scientist sits

It sits between a research prototype and a verification service:

- **Below:** the formal representation (a Pauli square, a system/property pair, or a domain-specific verifier).
- **At:** the generator/verifier loop and the exact checker.
- **Above:** the scientist loop, the collective, the photonic selector, and the report/census artifacts.

The strongest layer is the middle. The top layer is a research scaffold with measured defects. The bottom layer is a finite mathematical model. An investor should underwrite the middle and a plan for the top, not assume the top is already product-grade.

### 6.4 Novelty assessment: method, measurement, literature

| Claim | Status | Why |
|---|---|---|
| Wired exact generator/verifier into the harness loop | New implementation | The exact path is opt-in and uses the harness's own cycle/evidence/lemma machinery; not just a standalone script |
| 4,096 / 720 / 186 classification; 52 full; 8,864 signed full | New measured classification in this build | Reproducible enumerations and orbit decompositions; the underlying groups are known, the census is a computation |
| Lean proof of 12/3/15 and no-four-nonzero | New formalization | Finite Lean computation; the underlying Pauli facts are standard |
| Validity-based repair and fail-closed behavior | New fix / design correction | Addresses the v5 SAT-as-verification bug; the repair is measured |
| Exploration selection gain under structured validity | New measured result in this build | Thompson selection vs no-update/RR/random; but constructed regimes, not open hypotheses |
| "First autonomous AI scientist on a photonic Minsky substrate" | Claim, not established | Prior-art search found no direct hit; the build is simulated, and the generic loop is a rephraser; broader literature review needed |
| General NL scientific discovery | Not demonstrated | Text hypotheses fail closed; no NL parser; generic generator is a rephraser |

The honest summary: the build is a strong verification-first research artifact with a real exact core and a real negative-result culture. It is not yet a general autonomous scientist. The investment case depends on converting the exact core into a productized formal-language/verification service and fixing the generic loop.

</div>

<div class="page-break"></div>

## 7. Roadmap and milestones

### 7.1 Layer status

| Layer | Status | Evidence |
|---|---|---|
| Exact finite Mermin path | Working and tested | 4,096/4,096; 720 KS; 186 orbits; 183-campaign 0 disagreements |
| Wired harness integration | Working | `WiredExactScientist` uses the normal loop; 40/183 campaigns |
| Generic SMT validity | Repaired and tested | 2 verified / 2 rejected with countermodels / 1 fail-closed; old-vs-new demo |
| Generic ideation | Not product-grade | Template/rephrasing; v3 collective test shows non-novel outputs |
| Multi-agent collective | v3 runs but vacuous; v5 crashes | 4×25 test; `causal_dag` AttributeError |
| Photonic layer | Simulated; selection experiments | Fresh experiment numbers; no hardware |
| Census / Lean | Working and reproducible | 311/44,032; 52; 8,864; Lean 12/3/15 |
| NL-to-formal interface | Not implemented | Text hypotheses fail closed; no parser |
| Product/service | Not implemented | No API, tenancy, deployment, support, or paid pilot |

### 7.2 Milestones

| Milestone | Timing | Funded by | Evidence required |
|---|---|---|---|
| M0 fix collective + clean release | 0–1 month | Engineering | Regression test for `causal_dag`; v5 `run_collective` returns a report; tagged v6.2.1; clean build/hashes |
| M1 NL-to-formal + audit | 1–4 months | Engineering + audit | Formal-language schema; adversarial gold set; 0 false accepts / 0 false rejects on gold; external audit summary; migration/retention notes |
| M2 expand exact domains | 3–9 months | Engineering | Additional domains with independent verifiers; generalization tests; scale/cost measurements; no silent accepts |
| M3 productize / design partners | 6–12 months | Engineering + pilots | API/CLI, support model, 2–3 design partners, one paid pilot, measurable outcome |
| M4 scale / repeat use | 12–18 months | Pilots + distribution | Repeat use, renewal/expansion, support/ops review, cost per use case |

The seed is intended to reach M4 evidence, not to build a full autonomous-science platform. If the company needs more time, the next round should be raised on pilot data, not on a larger market slide.

### 7.3 What the roadmap deliberately does not do

- It does not claim photonic hardware or device performance.
- It does not claim general natural-language discovery without a formalization step.
- It does not claim a new physics theorem or a general n-qubit contextuality proof.
- It does not claim the multi-agent collective is product-grade until the crash is fixed and the collective is tested for truth-tracking/novelty.
- It does not build a full autonomous-science platform before a paid pilot and an external audit.

### 7.4 Go/no-go gates

- **M0 gate:** the v5 collective crash is fixed with a regression test; the clean release builds; the smoke gate still passes.
- **M1 gate:** the NL-to-formal pipeline passes an adversarial gold set with 0 false accepts and 0 false rejects; the audit finds no unresolved soundness/canonicality issue; a design partner can run a real workflow.
- **M2 gate:** at least one new domain passes an independent verifier and a negative control; scale/cost is measured; no silent wrong claims.
- **M3 gate:** one paid pilot with a measurable outcome; repeat-use intent; support/ops review.
- **Kill:** a reproducible soundness bug that cannot be fixed; an NL pipeline that cannot beat human formalization on the gold set; no design-partner interest after interviews and a pilot proposal; a cost/positioning that is worse than the status quo for every plausible use case.

</div>

<div class="page-break"></div>

## 8. Investment case and diligence

### 8.1 What is genuinely notable

- A working, reproducible exact finite path: 4,096/4,096 cross-checks, 720 KS, 186 orbits, 0 method disagreements in the 183-campaign, and a Lean proof of the two-qubit context-size theorem.
- A wired integration that uses the harness's own loop, not a standalone script: candidate generation, exact verification, confidence/evidence/lemma updates, and a final summary.
- A measured repair of the verification semantics: the old SAT-as-verification path accepted unsound claims; the new validity path rejects them with countermodels and fails closed without a formal property.
- A candid negative-result culture: the v5 audit exposed a vacuous hardcoded claim and discarded photonic outputs; the generic-path test exposes rephrasing and disaggregation; the v5 collective crash is documented.
- A clear next step — an NL-to-formal interface, a fixed collective, a clean release/audit, and a paid pilot — rather than a claim that the system is already a general AI scientist.

### 8.2 Business thesis

The near-term product is a verification-first research-infrastructure component: a formal-language interface plus exact checkers and auditable reports for AI-generated or AI-assisted research claims. The buyer is a research team, lab, or program that needs to know whether a specific claim is true, false, or unverified before spending money on it. The immediate wedge is the exact finite-domain gate (Mermin/KS/Clifford) as a demonstration and a starting point; the larger wedge is a general formal-language/verification service with domain checkers.

The photonic/Minsky substrate is a research differentiator, not the near-term revenue driver. The selection experiments show a real effect under structured validity; they do not show a hardware advantage. The report should not sell photonic speedup. It should sell the exact gate, the reproducibility, and the path from a finite demonstration to a general verification service.

### 8.3 Why now

AI research agents are being adopted faster than the verification layer; the 60% vs 5.8% paper/repository scan is a rough signal. Formal tooling is mature (Z3, Lean 4, exact enumeration). The two-qubit case is small enough to classify completely, which makes it a credible beachhead and a proof of concept for a general verification service. The risk is that the market is buyer-driven and slow; the build must find a named workflow and a paid pilot, not just a technically interesting core.

### 8.4 Use of funds (proposed $1.5M seed)

The allocation is a proposed structure, not a committed budget. It is built to buy a clean release, an external audit, the NL-to-formal pipeline, and a paid pilot.

| Category | Share | Amount | What it buys |
|---|---:|---:|---|
| Engineering/product | 45% | $675k | Tagged release/CI, collective fix/regression, NL-to-formal schema/prototype, domain expansions, benchmark suite, packaging |
| Security/crypto audit + independent review | 25% | $375k | External review of the exact verifier, census scripts, Lean proof, CLI/API design, remediation and audit summary |
| Design partners/pilots | 20% | $300k | Two or three design partners, one paid pilot, integration/support, customer-visible success metrics |
| Distribution/operations | 10% | $150k | Documentation, developer experience, packaging, pilot operations, legal/compliance review |
| **Total** | **100%** | **$1.5M** | Clean release + audit + NL pipeline + one paid pilot |

The audit line is not a contingency. A verifier with a subtle model/encoding bug is worse than a slower product; the old SAT-as-verification bug is the cautionary example. The allocation prioritizes audit and a real pilot before scale.

### 8.5 Milestones and use-of-funds alignment

| Milestone | Timing | Funded by | Evidence required |
|---|---|---|---|
| M0 clean release/audit prep | 0–3 months | Engineering + audit | Tagged release, clean build, hashes, regression test, audit prep |
| M1 NL-to-formal + audit | 1–4 months | Engineering + audit | Gold set, 0 false accepts/rejects, audit summary, migration notes |
| M2 domain expansion | 3–9 months | Engineering | Independent verifiers, generalization/negative controls, scale/cost |
| M3 design partners/paid pilot | 6–12 months | Pilots + distribution | One repeat use case, paid conversion/renewal, support/ops review |
| M4 scale | 12–18 months | Pilots + distribution | Unit economics, cost per use case, repeat revenue |

The seed should reach M4 evidence, not a full platform. If more time is needed, raise the next round on pilot data.

### 8.6 Team and operating model

**Team: founders Robert Garrison and Chad Coulter.** The current team is the two founders. No other roles or bios are claimed in this report. The founders built the harness, the exact path, the census, the Lean proof, the repair records, and the measurement harnesses. The immediate hiring plan, if the company raises, is for the roles the milestones require: a formal-methods/verification lead, a research-infrastructure/product engineer, and a pilot/developer-experience lead. This report deliberately does not invent a roster.

Key-person risk is real for a two-person team. Mitigations are documented build/test discipline, CI, paired work on the safety-critical paths, external audit, a data room with the full test report and reproducible build, and a hiring plan. The report does not claim a deep bench or a management team; it claims that the work is documented, tested, and auditable.

### 8.7 Risks and mitigations

| Risk | Why it matters | Mitigation |
|---|---|---|
| Prior art / non-novelty | Investors may discount the "first" claim | Lead with the exact core, the wired integration, the Lean proof, and the measured negative results; do not claim a new physics theorem; broaden the literature review |
| Generic loop is a rephraser / not truth-tracking | The "AI scientist" narrative may collapse | Fix the collective, add novelty/truth-tracking gates, and report the negative results; do not sell the generic loop until it passes |
| v5 collective crash | The documented multi-agent entry point is broken | Fix with `getattr`/regression test; clean release; test with/without seed |
| NL-to-formal is not implemented | Most research claims are natural language | Make M1 the first major milestone; do not claim NL verification before the gold set passes |
| Photonic layer is simulated | No hardware speed/coherence claim | Label simulation; measure selection policy only; pursue hardware integration as a separate roadmap |
| Two-qubit scope | The headline is narrow | Position as a beachhead; expand domains with independent verifiers; do not overclaim n-qubit |
| Audit/model bug | A soundness/canonicality bug breaks the core claim | External audit, adversarial gold sets, negative controls, reproducible builds, fail-closed behavior |
| Market estimates unreliable | A large TAM slide can obscure a small beachhead | Use bottom-up worksheets, design-partner data, paid pilots; label forecasts as planning assumptions |
| Two-person team / key-person risk | Execution risk for a capital-shaped build | Documented build, CI, audit, paired work, hiring plan, data room |
| No paid customer yet | The investment case is pre-revenue | Design-partner interviews, one paid pilot, measurable outcome, repeat-use path |

### 8.8 Diligence responses

| Question | Answer / current status | Milestone |
|---|---|---|
| What does it discover? | Exact KS contradictions in a finite 3×3 two-qubit domain; not new scientific claims. The generic path produces rephrasings, not novel hypotheses. | M1/M2 |
| Can it verify arbitrary claims? | Only formally stated properties or domain-specific verifiers. Text/no-property claims fail closed. | M1 |
| Is the photonic layer real? | No; simulated. The experiments measure selection policy, not device performance. | Separate hardware roadmap |
| Does the collective work? | v3 runs but is vacuous/rephrasings; v5 `run_collective` crashes on `causal_dag`. | M0 |
| What is the moat? | Exact verifier integration, reproducible census/Lean artifacts, audit trail, negative-result culture. Not a code-level moat. | M1/M2 |
| Is the primitive new? | Mermin/KS/Clifford are known; the census, wiring, Lean formalization, and repair are the build's contribution. | — |
| Why not use existing SAT/formal tools? | The build integrates them into a research loop and adds a finite-domain classification; Z3/Lean alone do not provide the wired experiment/evidence workflow. | Integration |
| Can a third party verify a result? | Yes for the exact model: brute force/analytic/Z3 agreement, witness, census CSV, Lean proof. Not for unformalized NL. | M1 |
| What does the test suite cover? | 65 files compile; smoke all pass; 183-campaign 0 disagreements; census 311/44,032; Lean 12/3/15; edge 8/8; generalization/KCBS/parity; formal demos. | M0 clean release |
| What is the performance? | Exact checks are small and fast; the report does not claim production throughput. The selection experiments are 1,500/300 trials. | M2 cost/scale |
| What would make this investable? | A named use case, paid pilot, NL pipeline with 0 false accepts, fixed collective, clean release/audit, repeat use. | M3/M4 |

### 8.9 What would make this investable

A named, paid use case where the exact gate is used; an NL-to-formal pipeline that passes an adversarial gold set with 0 false accepts and 0 false rejects; a fixed collective crash with a regression test; a clean tagged release and external audit; a measured scale/cost curve; and a repeat-use path. Those are the milestones that turn a strong technical artifact into an investable company. The technical report is the starting point; the business case is completed by pilots and unit economics.

### 8.10 The one-sentence thesis

The AI Scientist is a verification-first research harness whose exact finite-domain core is reproducible and formally audited, but whose generic ideation and multi-agent collective are not yet product-grade; the investment case rests on turning the exact gate and an NL-to-formal pipeline into a used research-infrastructure service, not on the "AI scientist" label.

</div>

<div class="page-break"></div>

## 9. What we will measure next

### 9.1 The measurement plan

| Question | Experiment | Metric / pass condition |
|---|---|---|
| Does the v5 collective crash go away? | Regression test with/without seed; 4×25 and 4×100 cycles | Exit 0; report schema valid; no `causal_dag` AttributeError; seed evidence disaggregated |
| Does the NL-to-formal pipeline work? | Adversarial gold set: true, false, ambiguous, unformalized, claim-inverted | 0 false accepts; 0 false rejects on gold; unformalized fails closed; human agreement |
| Does the exact path generalize? | New domains with independent verifiers; negative controls; larger finite spaces | 0 method disagreements; 0 silent wrong; independent checker agrees; scale/cost measured |
| Does the selection advantage hold in real structured spaces? | Pre-registered experiments with a real hypothesis pool; structured vs i.i.d. | Pre-registered effect size; not just synthetic; report null if flat |
| Is the census reproducible? | Clean checkout, tagged build, independent rebuild, hashes | Byte-identical CSVs or documented reproducible build; smoke gate passes |
| Will a lab pay? | Design-partner interviews, paid pilot, price discovery | Willingness to pay, usage, renewal, support cost, measurable outcome |
| Is the photonic layer worth pursuing? | Hardware integration spike or a clear simulation-only product decision | Measured device results or a documented decision to keep it simulated |
| Is the release reproducible? | Clean checkout, tagged build, artifact hashes, independent rebuild | Byte-identical or documented reproducible build; audit trail |

### 9.2 First 90 days

1. Fix the v5 collective crash and add a regression test; tag v6.2.1; rerun the full smoke gate.
2. Define the formal-language schema and an adversarial gold set (true, false, ambiguous, unformalized, inverted); build the NL-to-formal prototype; target 0 false accepts and 0 false rejects on the gold set.
3. Run an external audit/independent review of the exact verifier, census scripts, Lean proof, and any API/CLI design; remediate and publish an audit summary.
4. Build a scale/cost harness for the exact checks and the selection experiments; report per-check cost, not just microbenchmarks.
5. Run two design-partner interviews and one paid-pilot proposal; define the success metric before the pilot starts.

### 9.3 What would change our mind

- If the NL-to-formal pipeline cannot beat human formalization on the gold set, the general-service thesis is weak; the finite exact core may still be a useful tool, but not a company.
- If the collective fix reveals that the generic loop cannot be truth-tracked or novel, drop the "AI scientist" narrative and position as a verification library/service.
- If the exact path does not generalize to a second independent domain, the finite classification is a benchmark, not a platform.
- If design partners say they do not pay for verification infrastructure and prefer human review, the beachhead is wrong; pivot or stay a library.
- If a reproducible soundness/canonicality bug breaks the exact core, pause until it is fixed and re-audited.

### 9.4 Kill criteria

- A reproducible soundness bug that cannot be fixed within the current milestone.
- An NL pipeline that cannot beat human formalization on the gold set and no credible narrow use case.
- No paid or design-partner interest after two rounds of interviews and a pilot proposal.
- A cost/positioning that is materially worse than the status quo for every plausible use case.
- A team/regulatory constraint that prevents the required audit or formal-language work.

These are not reasons to stop doing the work; they are reasons to stop raising on a thesis the evidence does not support.

</div>

<div class="page-break"></div>

## Appendix A — Reproduce the demo and tests

### A.1 Build and test

From the extracted package root:

```bash
cd ai_scientist_v6.2_extracted/ai_scientist_v6
python3 smoke_test.py --full
```

Expected tail:

```text
V6.2 SMOKE: ALL CHECKS PASSED
```

The gate writes temporary JSON/CSV under the system temp directory and removes them on exit. It does not modify the shipped census. `MANIFEST.sha256` lists the shipped files and their SHA-256 digests.

### A.2 Wired exact campaign

```bash
python3 wired_exact.py --n 183 --max-cycles 183 --seed 7 --out /tmp/ai_wired183.json
```

Expected:

```text
candidates generated : 183
candidates verified  : 183
KS contradictions (discoveries, UNSAT): 20
noncontextual rejected (SAT)          : 163
verifier method disagreements         : 0
```

The 40-campaign:

```bash
python3 wired_exact.py --n 40 --max-cycles 40 --seed 7 --out /tmp/ai_wired40.json
```

Expected: 40/40, 6 KS, 34 rejected, 0 disagreements.

### A.3 Census and Lean

```bash
python3 predict_f.py
python3 verify_census.py
python3 full_clifford_census.py --csv /tmp/full_clifford_orbits.csv
python3 full_signed_clifford_census.py
cd lean && lean MerminContexts.lean
```

Expected: `oids checked: 311  mismatches: 0`; `oids: 311 rows: 44032 checks failed: 0`; the full census reports 52 orbits / 720 KS in one orbit; the signed census reports 8,864 orbits; Lean prints 12 / 3 / 15 / true / 16 and the `Pauli.no_four_nonzero` type.

### A.4 Formal demos

```bash
python3 demo_formal.py
python3 demo_repaired_verification.py
```

Expected: the 9-claim formal demo prints 3 proved / 3 refuted / 1 unsatisfiable / 1 satisfiable / 1 inconsistent_system; the repair demo prints 2 verified / 2 rejected with countermodels / 1 no-property unverified, and the old-vs-new contrast for `x -> p` and `() -> p`.

### A.5 Exploration experiments

```bash
python3 photonic_exploration_experiment.py
python3 photonic_integration_experiment.py
```

These take seconds to a couple of minutes each. The structured/uniform tables in §5.5 are from fresh runs on 2026-12-10.

### A.6 Artifact locations

- Package: `/home/sudosudo/ai_scientist_v6.2_extracted/ai_scientist_v6`
- This report: `/home/sudosudo/ai_scientist_investor_report.md`
- HTML/PDF: `/home/sudosudo/ai_scientist_investor_report.html`, `/home/sudosudo/ai_scientist_investor_report.pdf`
- Rebuild script: `/home/sudosudo/build_ai_scientist_report.py`
- Copies: `/home/sudosudo/svl/reports/`

## Appendix B — Snapshot manifest

| Item | Value |
|---|---|
| Package root | `ai_scientist_v6.2_extracted/ai_scientist_v6` |
| Version | 6.2.0 |
| Root files | 77 |
| Manifest lines | 164 |
| Python files compiled by smoke | 65 |
| Key harness | `photonic_qminsky_ai_scientist_v5.py` (85,494 B) |
| Prior lineage | `photonic_qminsky_ai_scientist_v3.py` (98,273 B) |
| Wired exact | `wired_exact.py` (11,100 B) |
| Exact verifier | `exact_verifier.py` (2,861 B) |
| Exact generator | `exact_generator.py` (2,099 B) |
| Acceptance gate | `smoke_test.py` (16,046 B) |
| Lean proof | `lean/MerminContexts.lean` (7,933 B) |
| Local census CSV | `census_576_orbits.csv` (2,925,336 B) |
| Signed census CSV | `full_signed_full_orbits.csv` (568,946 B) |
| Wired campaign record | `WIRED_EXACT_REPORT.json` (1,733 B) |

The manifest is a snapshot, not a guarantee that every file is load-bearing. The load-bearing set is the harness, exact generator/verifier, wired subclass, census scripts, Lean proof, repair records, and acceptance gate.

## Appendix C — Glossary

- **KS / Kochen–Specker:** a noncontextuality contradiction; no global ±1 assignment satisfies the context equations.
- **Mermin–Peres square:** a 3×3 two-qubit Pauli square whose six row/column contexts produce a KS contradiction.
- **Context:** a set of mutually commuting observables that can be measured jointly.
- **Orbit:** a set of squares related by the action of a group (local Cliffords, local×SWAP, full projective Clifford, signed full Clifford).
- **f:** the number of signed 576-orbits per unsigned oid; `f = |Stab| / |ker χ| = 2^rank`.
- **Validity:** the system implies the property for all assignments; the negation is UNSAT. SAT on the property alone is not validity.
- **Countermodel:** an assignment satisfying the system but violating the property; evidence of invalidity.
- **Fail closed:** when a claim cannot be checked, the result is `unverified`/rejection, not support.
- **Wired path:** the exact generator/verifier attached to hypotheses and run through the harness's normal loop.
- **Photonic layer:** the simulated register machine / Q-Seeding / DEC-JZ substrate; used for selection in the experiments, not for semantic truth.
- **Collective:** multiple agents with shared scratchpad/lemma library and cross-pollination; v3 runs but is vacuous, v5 entry point crashes.

## Appendix D — Measurement method and caveats

- **Fresh vs recorded.** Fresh means run on 2026-12-10 in this workspace. Recorded means from the package's shipped JSON/report or earlier documented runs. The report labels them.
- **Determinism.** Fixed seeds make the simulations and campaigns reproducible. Determinism does not imply novelty or truth.
- **Campaign vs census.** A wired campaign samples/generates candidates and verifies them; a census enumerates the full space and classifies it. The report does not conflate the two.
- **Constructed regimes.** The exploration experiments use structured phase-clustered validity or i.i.d. validity. They are not real hypothesis pools. The uniform result is a null, not a failure of the verifier.
- **Formal model.** The exact path is exact for the stated 9-cell/6-line/±1 model. A different formalization or a different scientific claim is not covered.
- **No hardware.** The photonic layer is simulated. No device performance, coherence, or throughput is claimed.
- **No NL parser.** Text hypotheses without formal properties fail closed. The report does not claim natural-language verification.
- **Market data.** Published estimates vary by scope; they are context, not forecasts. The bottom-up worksheet is a planning assumption, not demand measurement.
- **Team.** Two founders; no other bios or roles claimed. Key-person risk is explicit.

## Appendix E — Sources and market data

All sources accessed 2026-12-10. Market estimates are context; the report does not use a single point estimate.

| Claim | Source / scope |
|---|---|
| AI for scientific discovery: $5.85B (2026) → $34.78B (2035), 21.9% CAGR | Precedence Research, via GlobeNewswire, 2026-11-25; AI software/platforms, data infrastructure/HPC, and services for drugs/materials/chemicals |
| AI for scientific discovery: $4–6B (2026) → $51–77B (2036), 29% CAGR | Meticulous Research foresight brief; autonomous research agents, self-driving labs, discovery platform services, excluding conventional instruments |
| Agentic AI in scientific discovery/research: $0.4B (2026) → $2.4B (2030), 56.5% CAGR | The Business Research Company, 2026; narrower agentic/research-automation slice |
| Quantum computing software: $0.78B (2026) → $1.68B (2030), 21.2% CAGR | The Business Research Company, 2026; software/services, cloud/on-prem, simulation/ML/optimization |
| Quantum computing software: $1.25B (2026) → $2.51B (2030), 18.5% CAGR | Grand View Research, via Gaugius; broader software scope |
| Verification in ~60% of papers vs 5.8% of repositories | AILANTA industry scan, 2026; arXiv/GitHub cohort, not peer-reviewed; use as a directional signal only |

Internal sources: the v6.2.0 package, `smoke_test.py --full` log, `WIRED_EXACT_REPORT.json`, `wired_exact.py` 183/40 runs, `demo_formal.py`, `demo_repaired_verification.py`, `PHOTONIC_EXPLORATION_FINDINGS.md`, `REPAIR_verification.md`, `DISCOVERY_v5_verification_vacuous.md`, `lean/MerminContexts.lean`, and the census CSVs.

## Appendix F — Limitations, data room, and what is not included

### F.1 Limitations

- The build is a working tree, not a tagged release; the report is an investor technical memo, not a financial model.
- The photonic layer is simulated; no hardware results.
- The generic path is template/rephrasing; no NL understanding; no novel ideation.
- The v5 collective entry point crashes; the v3 collective is vacuous.
- The exact path is two-qubit; no n-qubit theorem.
- The Lean proof is a finite computation; it does not formalize the census or a general theorem.
- The market numbers are published estimates/planning assumptions; no paid customer or demand measurement.
- The team is two founders; no deep bench/management claimed.

### F.2 Data room (planned/available)

Available now: the package source, tests, census CSVs, Lean proof, repair/discovery records, exploration findings, and this report. The full smoke/wired/formal logs and the `WIRED_EXACT_REPORT.json` are reproducible from the package. A data room with audit reports, cap table, IP assignments, team bios, and customer/pilot data is planned but not included. The report does not claim those exist.

### F.3 What is not included

- Photonic hardware or device results.
- A production SaaS/API, tenancy, deployment, support, or SLA.
- A natural-language parser or general NL verification.
- A general n-qubit contextuality/Clifford theorem.
- A paid customer, pilot data, or willingness-to-pay measurement.
- Cap table, IP assignments, team bios beyond the two founders, or legal/compliance opinions.
- A guarantee that the generic collective is fixed; M0 is a proposal.

### F.4 Closing note

The AI Scientist is most valuable when it is read as a verification artifact with a strong exact core and an honest list of missing pieces. The finite classification, the wired exact path, the validity repair, and the Lean proof are real and reproducible. The generic ideation, the collective, and the photonic hardware story are not yet product-grade. The next step is not a larger claim; it is a fixed collective, a formal-language pipeline, an audit, and a paid pilot. If those happen, the exact core becomes a foundation. If they do not, the report should be read as a research artifact and a credible verification component, not a company.
