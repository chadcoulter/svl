# Reverse-mode trainer for the wide qminsky ansatz (same gates as qnn_wide.js).
# State is real [re(N), im(N)]; RY/RZ are 2x2 rotations applied separately
# to re and im; CNOT swaps amplitudes. Chunked checkpointing bounds memory.
import numpy as np
import sys
import time

Q = 12
LAYERS = 2
N = 1 << Q
SHAPE = [2] * Q


def make_gates(k, x0, x1):
    gates = [('ry', 0, x0 * np.pi, None), ('ry', 1, x1 * np.pi, None)]
    for _ in range(LAYERS):
        for i in range(Q):
            for _ in range(k):
                gates.append(('ry', i, None, None))
                gates.append(('rz', i, None, None))
        for i in range(Q - 1):
            gates.append(('cnot', i, i + 1, None))
        gates.append(('cnot', Q - 1, 0, None))
    pi = 0
    out = []
    for g in gates:
        if g[0] == 'cnot' or g[2] is not None:
            out.append(g)
        else:
            out.append((g[0], g[1], None, pi))
            pi += 1
    return out, pi


def to_z(x):
    return (x[:N] + 1j * x[N:]).reshape(SHAPE)


def to_x(z):
    z = np.asarray(z).reshape(-1)
    x = np.empty(2 * N)
    x[:N] = z.real
    x[N:] = z.imag
    return x


def apply_forward(x, kind, q, theta=None, target=None):
    z = to_z(x)
    if kind == 'cnot':
        idx = np.arange(N)
        a = idx[((idx >> q) & 1) == 0]
        b = a ^ (1 << target)
        flat = z.reshape(-1)
        za = flat[a].copy()
        zb = flat[b].copy()
        flat[a] = zb
        flat[b] = za
        z = flat.reshape(SHAPE)
    else:
        c = np.cos(theta / 2)
        s = np.sin(theta / 2)
        if kind == 'ry':
            M = np.array([[c, -s], [s, c]])
        else:
            M = np.array([[c, s], [-s, c]])
        zm = np.moveaxis(z, q, 0)
        z = np.moveaxis(np.tensordot(M, zm, axes=([1], [0])), 0, q)
    x[:] = to_x(z)


def apply_adjoint(g, kind, q, theta=None, target=None):
    gr = g[:N].reshape(SHAPE)
    gi = g[N:].reshape(SHAPE)
    if kind == 'cnot':
        idx = np.arange(N)
        a = idx[((idx >> q) & 1) == 0]
        b = a ^ (1 << target)
        fa = gr.reshape(-1)
        fb = gi.reshape(-1)
        xa = fa[a].copy()
        xb = fa[b].copy()
        fa[a] = xb
        fa[b] = xa
        ya = fb[a].copy()
        yb = fb[b].copy()
        fb[a] = yb
        fb[b] = ya
        g[:N] = fa.reshape(N)
        g[N:] = fb.reshape(N)
        return
    c = np.cos(theta / 2)
    s = np.sin(theta / 2)
    if kind == 'ry':
        Mt = np.array([[c, s], [-s, c]])
    else:
        Mt = np.array([[c, -s], [s, c]])
    for part in (gr, gi):
        pm = np.moveaxis(part, q, 0)
        part[:] = np.moveaxis(np.tensordot(Mt, pm, axes=([1], [0])), 0, q)
    g[:N] = gr.reshape(N)
    g[N:] = gi.reshape(N)


def loss_grad(x, y):
    re = x[:N]
    im = x[N:]
    p = np.sum(re[0::2] ** 2 + im[0::2] ** 2)
    p = min(1 - 1e-12, max(1e-12, p))
    loss = -(y * np.log(p) + (1 - y) * np.log(1 - p))
    dp = -(y / p - (1 - y) / (1 - p))
    g = np.zeros(2 * N)
    g[:N:2] = 2 * re[0::2] * dp
    g[N::2] = 2 * im[0::2] * dp
    return loss, g


def train_step(params, k, x0, x1, y, chunk=500):
    gates, nparam = make_gates(k, x0, x1)
    assert len(params) == nparam, (len(params), nparam)
    x = np.zeros(2 * N)
    x[0] = 1.0
    bounds = sorted(set([0] + list(range(0, len(gates) + 1, chunk)) + [len(gates)]))
    bstate = {0: x.copy()}
    for gi, g in enumerate(gates):
        if g[0] == 'cnot':
            apply_forward(x, 'cnot', g[1], None, g[2])
        else:
            theta = g[2] if g[2] is not None else params[g[3]]
            apply_forward(x, g[0], g[1], theta, None)
        if gi + 1 in bounds:
            bstate[gi + 1] = x.copy()
    loss, g = loss_grad(x, y)
    grads = np.zeros(nparam)
    for ci in range(len(bounds) - 2, -1, -1):
        sg, eg = bounds[ci], bounds[ci + 1]
        x = bstate[sg].copy()
        xs = [x.copy()]
        for gte in gates[sg:eg]:
            if gte[0] == 'cnot':
                apply_forward(x, 'cnot', gte[1], None, gte[2])
            else:
                theta = gte[2] if gte[2] is not None else params[gte[3]]
                apply_forward(x, gte[0], gte[1], theta, None)
            xs.append(x.copy())
        g_cur = g  # adjoint at eg, carried from the right
        for j in range(len(gates[sg:eg]) - 1, -1, -1):
            gte = gates[sg + j]
            xb = xs[j]
            if gte[0] == 'cnot':
                apply_adjoint(g_cur, 'cnot', gte[1], None, gte[2])
            elif gte[2] is not None:
                # fixed data-encoding rotation: adjoint only, no parameter
                apply_adjoint(g_cur, gte[0], gte[1], gte[2], None)
            else:
                theta = params[gte[3]]
                c = np.cos(theta / 2)
                s = np.sin(theta / 2)
                if gte[0] == 'ry':
                    dM = np.array([[-s / 2, -c / 2], [c / 2, -s / 2]])
                else:
                    dM = np.array([[-s / 2, c / 2], [-c / 2, -s / 2]])
                val = 0.0
                for off in (0, N):
                    xb_part = xb[off:off + N].reshape(SHAPE)
                    ga_part = g_cur[off:off + N].reshape(SHAPE)
                    xbm = np.moveaxis(xb_part, gte[1], 0)
                    gam = np.moveaxis(ga_part, gte[1], 0)
                    tmp = np.tensordot(dM, xbm, axes=([1], [0]))
                    val += np.sum(gam * tmp)
                grads[gte[3]] = val
                apply_adjoint(g_cur, gte[0], gte[1], theta, None)
    return loss, grads


if __name__ == '__main__':
    k = int(sys.argv[1]) if len(sys.argv) > 1 else 100
    rng = np.random.default_rng(0)
    params = rng.uniform(-0.5, 0.5, size=2 * Q * LAYERS * k)
    t0 = time.time()
    loss, grad = train_step(params, k, 0.3, -0.4, 1)
    print(f'k={k} params={len(params)} loss={loss:.6f} grad_norm={np.linalg.norm(grad):.6f} time={time.time()-t0:.3f}s')