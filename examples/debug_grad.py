#!/usr/bin/env python3
"""
Debug gradient verification for attention backward pass.
Prints intermediate values to identify the bug.
"""
import sys
import math


def softmax_attention_forward(Q, K, V, d_k):
    M = len(Q)
    N = len(K)
    D = len(V[0])
    K_dim = len(Q[0])

    scores = [[0.0] * N for _ in range(M)]
    for i in range(M):
        for j in range(N):
            scores[i][j] = sum(Q[i][k] * K[j][k] for k in range(K_dim)) / math.sqrt(d_k)

    P = [[0.0] * N for _ in range(M)]
    for i in range(M):
        row_max = max(scores[i])
        exp_sum = 0.0
        for j in range(N):
            P[i][j] = math.exp(scores[i][j] - row_max)
            exp_sum += P[i][j]
        for j in range(N):
            P[i][j] /= exp_sum

    O = [[0.0] * D for _ in range(M)]
    for i in range(M):
        for j in range(D):
            O[i][j] = sum(P[i][n] * V[n][j] for n in range(N))

    return O, P, scores


def attention_backward_analytic(dO, Q, K, V, P, d_k, debug=False):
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

    if debug:
        print(f"  dO_Vt = {[ [round(x,4) for x in row] for row in dO_Vt ]}")

    # dL/dS = P ⊙ (dO @ V^T - rowsum(dO @ V^T ⊙ P))  (MxN)
    dS = [[0.0] * N for _ in range(M)]
    for m in range(M):
        row_sum = sum(dO_Vt[m][n] * P[m][n] for n in range(N))
        if debug:
            print(f"  row {m}: row_sum(dO_Vt ⊙ P) = {row_sum:.6f}")
        for n in range(N):
            dS[m][n] = P[m][n] * (dO_Vt[m][n] - row_sum)

    if debug:
        print(f"  dS = {[ [round(x,6) for x in row] for row in dS ]}")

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
    O, _, _ = softmax_attention_forward(Q, K, V, d_k)
    return O


def loss_fn(O):
    return sum(O[i][j] for i in range(len(O)) for j in range(len(O[0])))


def numerical_gradient(Q, K, V, d_k, h=1e-5):
    M = len(Q)
    N = len(K)
    D = len(V[0])
    K_dim = len(Q[0])

    dQ_num = [[0.0] * K_dim for _ in range(M)]
    for i in range(M):
        for k in range(K_dim):
            Q_plus = [row[:] for row in Q]
            Q_minus = [row[:] for row in Q]
            Q_plus[i][k] += h
            Q_minus[i][k] -= h
            O_plus = compute_output(Q_plus, K, V, d_k)
            O_minus = compute_output(Q_minus, K, V, d_k)
            dQ_num[i][k] = (loss_fn(O_plus) - loss_fn(O_minus)) / (2 * h)

    dK_num = [[0.0] * K_dim for _ in range(N)]
    for j in range(N):
        for k in range(K_dim):
            K_plus = [row[:] for row in K]
            K_minus = [row[:] for row in K]
            K_plus[j][k] += h
            K_minus[j][k] -= h
            O_plus = compute_output(Q, K_plus, V, d_k)
            O_minus = compute_output(Q, K_minus, V, d_k)
            dK_num[j][k] = (loss_fn(O_plus) - loss_fn(O_minus)) / (2 * h)

    dV_num = [[0.0] * D for _ in range(N)]
    for n in range(N):
        for d in range(D):
            V_plus = [row[:] for row in V]
            V_minus = [row[:] for row in V]
            V_plus[n][d] += h
            V_minus[n][d] -= h
            O_plus = compute_output(Q, K, V_plus, d_k)
            O_minus = compute_output(Q, K, V_minus, d_k)
            dV_num[n][d] = (loss_fn(O_plus) - loss_fn(O_minus)) / (2 * h)

    return dQ_num, dK_num, dV_num


def main():
    print("Debug: Attention Gradient Verification")
    print("=" * 50)

    # Test 2: Larger 3x3 attention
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

    O2, P2, scores2 = softmax_attention_forward(Q2, K2, V2, d_k2)
    dO2 = [[1.0, -1.0], [0.5, 0.5], [-1.0, 1.0]]

    print(f"scores = {[ [round(x,4) for x in row] for row in scores2 ]}")
    print(f"P = {[ [round(x,4) for x in row] for row in P2 ]}")
    print(f"O = {[ [round(x,4) for x in row] for row in O2 ]}")
    print(f"dO = {dO2}")
    print(f"loss = {loss_fn(O2):.6f}")
    print()

    dQ2_ana, dK2_ana, dV2_ana = attention_backward_analytic(dO2, Q2, K2, V2, P2, d_k2, debug=True)
    print(f"\nAnalytic dL/dQ = {[ [round(x, 6) for x in row] for row in dQ2_ana ]}")
    print(f"Analytic dL/dK = {[ [round(x, 6) for x in row] for row in dK2_ana ]}")
    print(f"Analytic dL/dV = {[ [round(x, 6) for x in row] for row in dV2_ana ]}")

    dQ2_num, dK2_num, dV2_num = numerical_gradient(Q2, K2, V2, d_k2)
    print(f"\nNumerical dL/dQ = {[ [round(x, 6) for x in row] for row in dQ2_num ]}")
    print(f"Numerical dL/dK = {[ [round(x, 6) for x in row] for row in dK2_num ]}")
    print(f"Numerical dL/dV = {[ [round(x, 6) for x in row] for row in dV2_num ]}")

    # Element-wise comparison
    print("\nElement-wise comparison (analytic vs numerical):")
    print("dQ:")
    for i in range(len(dQ2_ana)):
        for j in range(len(dQ2_ana[0])):
            print(f"  [{i}][{j}] ana={dQ2_ana[i][j]:.6f} num={dQ2_num[i][j]:.6f} diff={abs(dQ2_ana[i][j]-dQ2_num[i][j]):.6f}")

    print("dK:")
    for i in range(len(dK2_ana)):
        for j in range(len(dK2_ana[0])):
            print(f"  [{i}][{j}] ana={dK2_ana[i][j]:.6f} num={dK2_num[i][j]:.6f} diff={abs(dK2_ana[i][j]-dK2_num[i][j]):.6f}")

    print("dV:")
    for i in range(len(dV2_ana)):
        for j in range(len(dV2_ana[0])):
            print(f"  [{i}][{j}] ana={dV2_ana[i][j]:.6f} num={dV2_num[i][j]:.6f} diff={abs(dV2_ana[i][j]-dV2_num[i][j]):.6f}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
