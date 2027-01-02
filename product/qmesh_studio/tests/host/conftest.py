"""Shared fixtures for the host tests.

The workgroup/account server tests need a per-test scratch directory for their
state files and server logs.  ``td`` is intentionally a plain ``tmp_path``: the
tests pass it straight to the CLI, so it must be a ``pathlib.Path`` that exists
and is writable, and it must be isolated per test (no shared state).
"""

import pytest


@pytest.fixture
def td(tmp_path):
    """Per-test scratch directory (Path) for CLI state files and logs."""
    return tmp_path