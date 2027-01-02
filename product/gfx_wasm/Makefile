PYTHON ?= python3
HERE := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

.PHONY: all build check test host site-check serve clean

all: build

build:
	$(PYTHON) $(HERE)/build.py

check: build
	$(PYTHON) $(HERE)/build.py --check

test: build
	$(PYTHON) $(HERE)/tests/test_gfx.py

host: build
	$(PYTHON) $(HERE)/host.py

site-check: build
	$(PYTHON) $(HERE)/tests/check_site.py

serve:
	cd $(HERE)/site && $(PYTHON) -m http.server 8781 --bind 127.0.0.1

clean:
	rm -rf $(HERE)/build $(HERE)/__pycache__ $(HERE)/tests/__pycache__
	rm -f $(HERE)/site/gfx.wasm $(HERE)/site/manifest.json $(HERE)/site/expected.json $(HERE)/site/scene.json