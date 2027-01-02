PYTHON ?= python3
NODE ?= node

.PHONY: all build presets test-core test-e2e test-qnn check verify kernels git-kernel verify-git hash-kernel verify-hash verify-qmany verify-gates verify-qec verify-shor verify-noisy verify-space serve qdozer clean

all: build presets verify kernels

build:
	$(PYTHON) build.py

presets:
	$(PYTHON) generate_presets.py

kernels: git-kernel hash-kernel
	$(PYTHON) build_kernels.py

git-kernel:
	$(PYTHON) build_git.py

hash-kernel:
	$(PYTHON) build_hashes.py

verify-git:
	$(PYTHON) build_git.py --check
	$(PYTHON) ../../examples/git_svl/git_svl_harness.py

verify-hash:
	$(PYTHON) build_hashes.py --check
	$(PYTHON) ../../examples/hashes/hash_harness.py

verify-qmany:
	$(PYTHON) build_kernels.py --check
	$(PYTHON) ../../examples/qmany_harness.py

verify-gates:
	$(PYTHON) build_kernels.py --check
	$(PYTHON) ../../examples/gates_harness.py

verify-qec:
	$(PYTHON) ../../examples/qec_harness.py

verify-shor:
	$(PYTHON) ../../examples/qec_shor_harness.py

verify-noisy:
	$(PYTHON) ../../examples/qec_noisy_harness.py

verify-space:
	$(PYTHON) ../../examples/qec_space_harness.py

verify-kernels:
	$(PYTHON) build_kernels.py --check

verify:
	$(PYTHON) verify.py

# Fast deterministic core tests (no browser).
test-core:
	$(NODE) test_qnn_core.js
	$(NODE) test_seed_core.js
	$(NODE) test_qnn_text.js
	$(NODE) test_hybrid_core.js

# Heavy core suite (full finite-difference sweep, ~3 min); not in the fast gate.
test-llm:
	$(NODE) test_llm_core.js

# Browser acceptance suite: drives every demo app through its UI and asserts
# the numbers it prints. Needs CHROME_BIN or chrome/chromium on PATH.
test-e2e:
	$(NODE) tests/e2e/run.mjs

test-qnn:
	$(NODE) tests/e2e/run.mjs --with-qnn

# Host-service guard tests: auth, SSRF refusal, anchor log, rate limits.
test-host:
	$(PYTHON) tests/host/test_proxy_guard.py
	$(PYTHON) tests/host/test_accounts.py
	$(PYTHON) tests/host/test_app_transports.py
	$(PYTHON) tests/host/test_collab_relay.py
	$(PYTHON) tests/host/test_workgroups.py

# The pilot gate: wasm/model verification + core tests + host + real-browser e2e.
check: verify test-core test-host test-e2e

serve:
	$(PYTHON) tools/serve_stack.py --proxy-port 8000 --wg-port 8765

# The proxy alone (use when wg_server.py is already running on :8765).
serve-proxy:
	$(PYTHON) proxy_server.py --port 8000

serve-static:
	cd site && $(PYTHON) -m http.server 8000

# qdozer retro cluster: loads 350k templates (~40 s), forks N workers, serves
# /status /solve /batch /bench on :8791. The OS reaches it through /qdz/* on
# the proxy, so run this next to `make serve`.
QDOZER_PY ?= $(HOME)/.hermes/qdozer-env/bin/python
qdozer:
	$(QDOZER_PY) cluster/qdozer_cluster.py --port 8791 --nodes 4

clean:
	rm -f site/qmesh_studio.wasm site/presets.json