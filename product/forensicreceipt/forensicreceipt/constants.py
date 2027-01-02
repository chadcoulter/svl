"""ForensicReceipt product constants.

ForensicReceipt records and verifies the result of an authorized hash-recovery
run. It is an evidence/report surface, not the attack core: it does not crack
anything and it does not include the plaintext unless the caller explicitly
asks for that. The report is a hash commitment over the evidence so a verifier
can check that the recorded fields were not changed.
"""

from __future__ import annotations

SCHEMA = "forensicreceipt/report/1"
PRODUCT_NAME = "forensicreceipt"
VERSION = "0.1.0"

LIMITS: tuple[str, ...] = (
    "Authorized recovery evidence only: use on hashes, wordlists, and cases you "
    "own or are explicitly authorized to process. Do not use on third-party "
    "credentials or systems without authorization.",
    "This product records and verifies a result; it does not run the recovery "
    "attack and is not a faster or more general cracker than the runner that "
    "produced the result.",
    "The default report includes a SHA-256 of the recovered plaintext but not "
    "the plaintext itself. Supplying the plaintext is a separate, explicit "
    "action; handle it as sensitive evidence.",
    "A valid report proves that the recorded evidence and manifest are internally "
    "consistent. It does not prove that the runner used the claimed wordlist, "
    "mask, or candidate count; that requires trust in the runner or independent "
    "reproduction.",
    "This is not a legal opinion, a chain-of-custody system, or a substitute for "
    "a forensic laboratory's own evidence controls.",
)