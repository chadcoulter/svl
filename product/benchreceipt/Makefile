PY ?= python3

.PHONY: install test demo clean

install:
	$(PY) -m pip install -e ".[test]"

test:
	$(PY) -m pytest -q

demo:
	$(PY) -m benchreceipt demo --out reports/demo --format both

clean:
	rm -rf build dist "*.egg-info" .pytest_cache reports/demo
	find . -type d -name __pycache__ -prune -exec rm -rf {} +