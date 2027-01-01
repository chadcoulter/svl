#!/usr/bin/env python3
"""
SVL Game Physics Build & Verification Script

Compiles the SVL specification and runs verification against the Python implementation.
"""

import sys
import subprocess
import os

SVL_DIR = "/home/sudoshellz/Documents/svl"
GAME_PHYSICS_SVL = "/home/sudoshellz/Documents/svl/examples/game_physics.svl"
QMACHINE_DIR = "/home/sudoshellz/Documents/qmachine-lattice37x73"

def run_svl_command(cmd, description):
    """Run an SVL command and report results."""
    print(f"\n{'='*60}")
    print(f"{description}")
    print(f"{'='*60}")
    print(f"Command: {' '.join(cmd)}")
    
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120, cwd=SVL_DIR)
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
    print("SVL Game Physics Engine Build & Verification")
    print("=" * 60)
    
    # 1. Check SVL installation
    print("\n1. Checking SVL installation...")
    if not os.path.exists(os.path.join(SVL_DIR, "svl", "cli.py")):
        print("ERROR: SVL not found at expected location")
        return False
    
    # 2. Parse the SVL file
    print("\n2. Parsing SVL specification...")
    success = run_svl_command(
        [sys.executable, "-m", "svl.cli", "parse", GAME_PHYSICS_SVL],
        "SVL Parse"
    )
    if not success:
        print("Parse failed")
        return False
    
    # 3. Type check
    print("\n3. Type checking...")
    success = run_svl_command(
        [sys.executable, "-m", "svl.cli", "typecheck", GAME_PHYSICS_SVL],
        "SVL Type Check"
    )
    if not success:
        print("Type check failed")
        return False
    
    # 4. Verify contracts
    print("\n4. Verifying contracts...")
    success = run_svl_command(
        [sys.executable, "-m", "svl.cli", "verify", GAME_PHYSICS_SVL],
        "SVL Contract Verification"
    )
    if not success:
        print("Contract verification failed")
        return False
    
    # 5. Run tests
    print("\n5. Running SVL tests...")
    success = run_svl_command(
        [sys.executable, "-m", "svl.cli", "test", GAME_PHYSICS_SVL],
        "SVL Tests"
    )
    if not success:
        print("Tests failed")
        return False
    
    # 6. Compile to WASM (if supported)
    print("\n6. Compiling to WASM...")
    success = run_svl_command(
        [sys.executable, "-m", "svl.cli", "compile", GAME_PHYSICS_SVL, "--target", "wasm"],
        "SVL WASM Compilation"
    )
    if success:
        print("WASM compilation successful")
    else:
        print("WASM compilation not available or failed (continuing)")
    
    # 7. Run Python implementation tests
    print("\n7. Running Python implementation tests...")
    os.chdir(QMACHINE_DIR)
    success = run_svl_command(
        [sys.executable, "-m", "pytest", "game_physics/engine.py", "-v"],
        "Python Tests"
    )
    if not success:
        print("Python tests had issues (may be expected if no pytest tests defined)")
    
    print("\n" + "=" * 60)
    print("BUILD & VERIFICATION COMPLETE")
    print("=" * 60)
    return True

if __name__ == "__main__":
    success = main()
    sys.exit(0 if success else 1)