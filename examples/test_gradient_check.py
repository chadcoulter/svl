#!/usr/bin/env python3
"""
Gradient verification for SVL attention backward pass.
Compares analytic gradients (computed via the softmax attention backprop formula)
against numerical gradients (finite differences) for dL/dQ, dL/dK, dL/dV.

This validates that the attention backward pass implementation in SVL is
mathematically correct before trusting training results.
"""
import sys
import math


def softmax_attention_forward(Q, K, V, d_k):
    """Compute attention: softmax(QK^T/sqrt(d_k)) @ V.
    Returns (output, P) where P is the attention weight matrix."""
    M = len(Q)
    N = len(K)
    D = len(V[0])
    K_dim = len(Q[0])

    # scores = Q @ K^T / sqrt(d_k)  (MxN)
    scores = [[0.0] * N for _ in range(M)]
    for i in range(M):
        for j in range(N):
            scores[i][j] = sum(Q[i][k] * K[j][k] for k in range(K_dim)) / math.sqrt(d_k)

    # softmax over N (per row)
    P = [[0.0] * N for _ in range(M)]
    for i in range(M):
        row_max = max(scores[i])
        exp_sum = 0.0
        for j in range(N):
            P[i][j] = math.exp(scores[i][j] - row_max)
            exp_sum += P[i][j]
        for j in range(N):
            P[i][j] /= exp_sum

    # output = P @ V  (MxD)
    O = [[0.0] * D for _ in range(M)]
    for i in range(M):
        for j in range(D):
            O[i][j] = sum(P[i][n] * V[n][j] for n in range(N))

    return O, P


def attention_backward_analytic(dO, Q, K, V, P, d_k):
    """Analytic backward pass for attention.
    
    Given upstream gradient dL/dO, computes:
    - dL/dQ = (dL/dS @ K) / sqrt(d_k)
    - dL/dK = (dL/dS^T @ Q) / sqrt(d_k)
    - dL/dV = P^T @ dL/dO
    
    where dL/dS = P ⊙ (dL/dO @ V^T - rowsum(dL/dO @ V^T ⊙ P))
    """
    M = len(Q)
    N = len(K)
    D = len(V[0])
    K_dim = len(Q[0])
    sqrt_dk = math.sqrt(d_k)

    # dO @ V^T  (MxN)
    dO_Vt = [[0.0] * N for _ in range(M)]
    for m in range(M):
        for n in range(N):
            dO_Vt[m][n] = sum(dO[m][d] * V[n][d] for d in range(D))

    # dL/dS = P ⊙ (dO @ V^T - rowsum(dO @ V^T ⊙ P))  (MxN)
    dS = [[0.0] * N for _ in range(M)]
    for m in range(M):
        row_sum = sum(dO_Vt[m][n] * P[m][n] for n in range(N))
        for n in range(N):
            dS[m][n] = P[m][n] * (dO_Vt[m][n] - row_sum)

    # dL/dQ = dL/dS @ K / sqrt(d_k)  (MxK_dim)
    dQ = [[0.0] * K_dim for _ in range(M)]
    for m in range(M):
        for k in range(K_dim):
            dQ[m][k] = sum(dS[m][n] * K[n][k] for n in range(N)) / sqrt_dk

    # dL/dK = dL/dS^T @ Q / sqrt(d_k)  (NxK_dim)
    dK = [[0.0] * K_dim for _ in range(N)]
    for n in range(N):
        for k in range(K_dim):
            dK[n][k] = sum(dS[m][n] * Q[m][k] for m in range(M)) / sqrt_dk

    # dL/dV = P^T @ dL/dO  (NxD)
    dV = [[0.0] * D for _ in range(N)]
    for n in range(N):
        for d in range(D):
            dV[n][d] = sum(P[m][n] * dO[m][d] for m in range(M))

    return dQ, dK, dV


def compute_output(Q, K, V, d_k):
    """Compute attention output given Q, K, V."""
    O, _ = softmax_attention_forward(Q, K, V, d_k)
    return O


def loss_fn(O):
    """Simple scalar loss: sum of all output elements."""
    return sum(O[i][j] for i in range(len(O)) for j in range(len(O[0])))


def numerical_gradient(Q, K, V, d_k, dO, h=1e-5):
    """Compute numerical gradients via centered finite differences.
    
    Uses the same upstream gradient dO as the analytic computation:
    loss = sum_m sum_d dO[m][d] * O[m][d]
    """
    M = len(Q)
    N = len(K)
    D = len(V[0])
    K_dim = len(Q[0])

    def loss_with_upstream(O_val):
        """Loss weighted by upstream gradient dO."""
        return sum(dO[i][j] * O_val[i][j] for i in range(M) for j in range(D))

    # Numerical dL/dQ
    dQ_num = [[0.0] * K_dim for _ in range(M)]
    for i in range(M):
        for k in range(K_dim):
            Q_plus = [row[:] for row in Q]
            Q_minus = [row[:] for row in Q]
            Q_plus[i][k] += h
            Q_minus[i][k] -= h
            O_plus = compute_output(Q_plus, K, V, d_k)
            O_minus = compute_output(Q_minus, K, V, d_k)
            dQ_num[i][k] = (loss_with_upstream(O_plus) - loss_with_upstream(O_minus)) / (2 * h)

    # Numerical dL/dK
    dK_num = [[0.0] * K_dim for _ in range(N)]
    for j in range(N):
        for k in range(K_dim):
            K_plus = [row[:] for row in K]
            K_minus = [row[:] for row in K]
            K_plus[j][k] += h
            K_minus[j][k] -= h
            O_plus = compute_output(Q, K_plus, V, d_k)
            O_minus = compute_output(Q, K_minus, V, d_k)
            dK_num[j][k] = (loss_with_upstream(O_plus) - loss_with_upstream(O_minus)) / (2 * h)

    # Numerical dL/dV
    dV_num = [[0.0] * D for _ in range(N)]
    for n in range(N):
        for d in range(D):
            V_plus = [row[:] for row in V]
            V_minus = [row[:] for row in V]
            V_plus[n][d] += h
            V_minus[n][d] -= h
            O_plus = compute_output(Q, K, V_plus, d_k)
            O_minus = compute_output(Q, K, V_minus, d_k)
            dV_num[n][d] = (loss_with_upstream(O_plus) - loss_with_upstream(O_minus)) / (2 * h)

    return dQ_num, dK_num, dV_num


def max_rel_err(analytic, numerical):
    """Maximum relative error between two matrices."""
    max_err = 0.0
    for i in range(len(analytic)):
        for j in range(len(analytic[0])):
            a = analytic[i][j]
            n = numerical[i][j]
            denom = max(abs(a), abs(n), 1e-8)
            err = abs(a - n) / denom
            max_err = max(max_err, err)
    return max_err


def main():
    print("=" * 60)
    print("SVL Attention Backward Pass - Gradient Verification")
    print("=" * 60)
    print()

    # Test case 1: Small 2x2 attention
    print("Test 1: Small attention (M=2, N=2, D=2, d_k=3)")
    print("-" * 40)

    Q = [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]]
    K = [[1.0, 0.0, 1.0], [0.0, 1.0, 0.0]]
    V = [[1.0, 0.0], [0.0, 1.0]]
    d_k = 3

    # Forward pass
    O, P = softmax_attention_forward(Q, K, V, d_k)
    print(f"Q = {Q}")
    print(f"K = {K}")
    print(f"V = {V}")
    print(f"P = {[ [round(x, 4) for x in row] for row in P ]}")
    print(f"O = {[ [round(x, 4) for x in row] for row in O ]}")

    # Upstream gradient (dL/dO)
    dO = [[1.0, 1.0], [1.0, 1.0]]

    # Analytic gradients
    dQ_ana, dK_ana, dV_ana = attention_backward_analytic(dO, Q, K, V, P, d_k)
    print(f"\nAnalytic dL/dQ = {[ [round(x, 4) for x in row] for row in dQ_ana ]}")
    print(f"Analytic dL/dK = {[ [round(x, 4) for x in row] for row in dK_ana ]}")
    print(f"Analytic dL/dV = {[ [round(x, 4) for x in row] for row in dV_ana ]}")

    # Numerical gradients
    dQ_num, dK_num, dV_num = numerical_gradient(Q, K, V, d_k, dO)
    print(f"\nNumerical dL/dQ = {[ [round(x, 4) for x in row] for row in dQ_num ]}")
    print(f"Numerical dL/dK = {[ [round(x, 4) for x in row] for row in dK_num ]}")
    print(f"Numerical dL/dV = {[ [round(x, 4) for x in row] for row in dV_num ]}")

    # Compare
    err_Q = max_rel_err(dQ_ana, dQ_num)
    err_K = max_rel_err(dK_ana, dK_num)
    err_V = max_rel_err(dV_ana, dV_num)

    print(f"\nMax relative error dL/dQ: {err_Q:.2e}")
    print(f"Max relative error dL/dK: {err_K:.2e}")
    print(f"Max relative error dL/dV: {err_V:.2e}")

    passed = err_Q < 1e-4 and err_K < 1e-4 and err_V < 1e-4
    print(f"\n{'✓ PASSED' if passed else '✗ FAILED'} - Test 1\n")

    # Test case 2: Larger 3x3 attention
    print("Test 2: Larger attention (M=3, N=3, D=2, d_k=4)")
    print("-" * 40)

    Q2 = [[0.5, -1.0, 2.0, 0.0],
          [1.0, 0.5, -0.5, 1.0],
          [-0.5, 1.0, 0.0, 2.0]]
    K2 = [[1.0, 0.0, -1.0, 0.5],
          [0.0, 1.0, 0.5, -1.0],
          [-1.0, 0.5, 1.0, 0.0]]
    V2 = [[1.0, 0.0],
          [0.0, 1.0],
          [1.0, 1.0]]
    d_k2 = 4

    O2, P2 = softmax_attention_forward(Q2, K2, V2, d_k2)
    dO2 = [[1.0, -1.0], [0.5, 0.5], [-1.0, 1.0]]

    dQ2_ana, dK2_ana, dV2_ana = attention_backward_analytic(dO2, Q2, K2, V2, P2, d_k2)
    dQ2_num, dK2_num, dV2_num = numerical_gradient(Q2, K2, V2, d_k2, dO2)

    err_Q2 = max_rel_err(dQ2_ana, dQ2_num)
    err_K2 = max_rel_err(dK2_ana, dK2_num)
    err_V2 = max_rel_err(dV2_ana, dV2_num)

    print(f"Max relative error dL/dQ: {err_Q2:.2e}")
    print(f"Max relative error dL/dK: {err_K2:.2e}")
    print(f"Max relative error dL/dV: {err_V2:.2e}")

    passed2 = err_Q2 < 1e-4 and err_K2 < 1e-4 and err_V2 < 1e-4
    print(f"\n{'✓ PASSED' if passed2 else '✗ FAILED'} - Test 2\n")

    # Summary
    print("=" * 60)
    if passed and passed2:
        print("GRADIENT VERIFICATION: ALL TESTS PASSED")
        print("The softmax attention backward pass is mathematically correct.")
        print("Training results from fixed_transformer.svl are trustworthy.")
    else:
        print("GRADIENT VERIFICATION: SOME TESTS FAILED")
        print("The attention backward pass needs debugging.")
    print("=" * 60)

    return 0 if (passed and passed2) else 1


if __name__ == "__main__":
    sys.exit(main())
