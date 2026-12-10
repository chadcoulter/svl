PYTHON ?= python3

.PHONY: all build presets verify kernels serve clean

all: build presets verify kernels

build:
	$(PYTHON) build.py

presets:
	$(PYTHON) generate_presets.py

kernels:
	$(PYTHON) build_kernels.py

verify-kernels:
	$(PYTHON) build_kernels.py --check

verify:
	$(PYTHON) verify.py

serve:
	$(PYTHON) proxy_server.py --port 8000

serve-static:
	cd site && $(PYTHON) -m http.server 8000

clean:
	rm -f site/qmesh_studio.wasm site/presets.json