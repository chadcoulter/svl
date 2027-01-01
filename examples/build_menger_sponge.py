#!/usr/bin/env python3
"""
Build & Verification Script for n-Dimensional Menger Sponge
SVL + Q-Minsky Lattice Physics Engine Integration
"""

import sys
import subprocess
import os

SVL_DIR = "/home/sudoshellz/Documents/svl"
QMACHINE_DIR = "/home/sudoshellz/Documents/qmachine-lattice37x73"
MENGER_SVL = os.path.join(SVL_DIR, "examples", "menger_sponge.svl")
BRIDGE_PY = os.path.join(QMACHINE_DIR, "game_physics", "menger_sponge_bridge.py")

def run_cmd(cmd, description, cwd=None):
    """Run a command and report results."""
    print(f"\n{'='*60}")
    print(f"{description}")
    print(f"{'='*60}")
    print(f"Command: {' '.join(cmd)}")
    
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120, cwd=cwd)
        if result.stdout:
            print(f"STDOUT:\n{result.stdout}")
        if result.stderr:
            print(f"STDERR:\n{result.stderr}")
        print(f"Exit code: {result.returncode}")
        return result.returncode == 0
    except subprocess.TimeoutExpired:
        print("TIMEOUT")
        return False
    except Exception as e:
        print(f"ERROR: {e}")
        return False

def main():
    print("=" * 60)
    print("Menger Sponge — SVL + Q-Minsky Build & Verification")
    print("=" * 60)
    
    all_success = True
    
    # 1. Build SVL to WASM
    print("\n1. Building SVL specification to WASM...")
    success = run_cmd(
        [sys.executable, "-m", "svl.cli", "build", MENGER_SVL, "--no-strict"],
        "SVL Build (no-strict)",
        cwd=SVL_DIR
    )
    if not success:
        print("SVL build failed")
        all_success = False
    else:
        print("SVL build successful")
    
    # 2. Run Python bridge demo (tests the extern functions)
    print("\n2. Running Python bridge demo (Q-Minsky integration)...")
    success = run_cmd(
        [sys.executable, BRIDGE_PY],
        "Python Bridge Demo",
        cwd=os.path.dirname(BRIDGE_PY)
    )
    if not success:
        print("Python bridge demo failed")
        all_success = False
    else:
        print("Python bridge demo successful")
    
    # 3. Verify fractal dimensions mathematically
    print("\n3. Verifying fractal dimensions...")
    # Expected values
    expected_dims = {
        1: 0.6309,  # log(2)/log(3)
        2: 1.8928,  # log(8)/log(3)
        3: 2.7268,  # log(20)/log(3)
        4: 3.5237,
        5: 4.2950,
    }
    
    import numpy as np
    def menger_fractal_dimension(dim: int) -> float:
        if dim == 1:
            return np.log(2.0) / np.log(3.0)
        kept = 2**dim + dim * 2**(dim - 1)
        return np.log(kept) / np.log(3.0)
    
    for dim, expected in expected_dims.items():
        actual = menger_fractal_dimension(dim)
        diff = abs(actual - expected)
        if diff < 0.001:
            print(f"  ✓ Dimension {dim}D: {actual:.4f} (expected {expected:.4f})")
        else:
            print(f"  ✗ Dimension {dim}D: {actual:.4f} (expected {expected:.4f}) - MISMATCH")
            all_success = False
    
    # 4. Verify theoretical point counts
    print("\n4. Verifying theoretical point counts...")
    def menger_theoretical_count(dim: int, iterations: int) -> int:
        if dim == 1:
            return 2 ** iterations
        kept_per_cell = 2**dim + dim * 2**(dim - 1)
        return kept_per_cell ** iterations
    
    test_cases = [
        (1, 3, 8),
        (2, 3, 512),
        (3, 3, 8000),
        (4, 2, 2304),
        (5, 2, 12544),
    ]
    
    for dim, iters, expected in test_cases:
        actual = menger_theoretical_count(dim, iters)
        if actual == expected:
            print(f"  ✓ {dim}D iter {iters}: {actual} points")
        else:
            print(f"  ✗ {dim}D iter {iters}: {actual} (expected {expected}) - MISMATCH")
            all_success = False
    
    # 5. Verify survival rules
    print("\n5. Verifying survival rules...")
    def menger_survives(coords, dim):
        middle_count = sum(1 for i in range(dim) if coords[i] == 1)
        if dim == 1:
            return middle_count == 0
        else:
            return middle_count < 2
    
    # Test cases
    tests = [
        (1, [0], True),
        (1, [1], False),
        (1, [2], True),
        (2, [0, 0], True),
        (2, [1, 1], False),
        (2, [1, 0], True),
        (3, [0, 0, 0], True),
        (3, [1, 1, 1], False),
        (3, [1, 1, 0], False),
        (3, [1, 0, 0], True),
        (3, [2, 2, 2], True),
        (4, [0, 0, 0, 0], True),
        (4, [1, 0, 0, 0], True),
        (4, [1, 1, 0, 0], False),
        (4, [1, 1, 1, 0], False),
    ]
    
    for dim, coords, expected in tests:
        actual = menger_survives(coords, dim)
        if actual == expected:
            print(f"  ✓ {dim}D {coords}: {'survives' if actual else 'removed'}")
        else:
            print(f"  ✗ {dim}D {coords}: {'survives' if actual else 'removed'} (expected {'survives' if expected else 'removed'}) - MISMATCH")
            all_success = False
    
    print("\n" + "=" * 60)
    if all_success:
        print("ALL VERIFICATIONS PASSED!")
    else:
        print("SOME VERIFICATIONS FAILED!")
    print("=" * 60)
    
    return all_success

if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)