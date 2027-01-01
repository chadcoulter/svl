#!/usr/bin/env python3
"""
Build & Verification Script for Menger-Tesseract Hybrid
SVL + Q-Minsky Lattice Physics Engine Integration
"""

import sys
import subprocess
import os

SVL_DIR = "/home/sudoshellz/Documents/svl"
QMACHINE_DIR = "/home/sudoshellz/Documents/qmachine-lattice37x73"
HYBRID_SVL = os.path.join(SVL_DIR, "examples", "menger_tesseract_hybrid.svl")
BRIDGE_PY = os.path.join(QMACHINE_DIR, "game_physics", "menger_tesseract_hybrid_bridge.py")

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
    print("Menger-Tesseract Hybrid — SVL + Q-Minsky Build & Verification")
    print("=" * 60)
    
    all_success = True
    
    # 1. Build SVL to WASM
    print("\n1. Building SVL specification to WASM...")
    success = run_cmd(
        [sys.executable, "-m", "svl.cli", "build", HYBRID_SVL, "--no-strict"],
        "SVL Build (no-strict)",
        cwd=SVL_DIR
    )
    if not success:
        print("SVL build failed")
        all_success = False
    else:
        print("SVL build successful")
    
    # 2. Run Python bridge demo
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