#!/usr/bin/env python3
"""Independent reference renderer for the gfx engine (the test oracle).

This module deliberately shares no code with gfx.svl.  It implements the same
written specification (SPEC.md) with a separate structure: per-primitive loops,
a separate blend function, and a separate triangle edge/top-left implementation.
It is used to diff every pixel of every test scene.

Triangle coverage uses doubled integer coordinates and pixel centers at
(2x+1, 2y+1), with the top-left rule.  render_strict() is the same coverage
with strict interior (all edge values > 0); it is only valid for triangles that
contain no pixel center exactly on an edge, which the test harness checks.
"""
from __future__ import annotations

MAX_DEPTH = 2147483647
LIM = 4096


def blend(dst: int, r: int, g: int, b: int, a: int) -> int:
    dr = dst // 65536
    dg = (dst // 256) % 256
    db = dst % 256
    nr = (r * a + dr * (255 - a) + 127) // 255
    ng = (g * a + dg * (255 - a) + 127) // 255
    nb = (b * a + db * (255 - a) + 127) // 255
    return nr * 65536 + ng * 256 + nb


def _put(buf, zbuf, idx, z, color):
    r, g, b, a = color
    if z < zbuf[idx]:
        zbuf[idx] = z
        buf[idx] = blend(buf[idx], r, g, b, a)


def _in_range(v: int) -> bool:
    return -LIM <= v <= LIM


def fill_rect(buf, zbuf, w, h, x, y, rw, rh, z, color):
    if rw < 0 or rh < 0:
        return -1
    if not (_in_range(x) and _in_range(y) and _in_range(rw) and _in_range(rh)):
        return 0
    x0 = max(x, 0)
    y0 = max(y, 0)
    x1 = min(x + rw, w)
    y1 = min(y + rh, h)
    for yy in range(y0, y1):
        for xx in range(x0, x1):
            _put(buf, zbuf, yy * w + xx, z, color)
    return 0


def fill_circle(buf, zbuf, w, h, cx, cy, rad, z, color):
    if rad < 0:
        return -1
    if not (_in_range(cx) and _in_range(cy) and _in_range(rad)):
        return 0
    x0 = max(cx - rad, 0)
    x1 = min(cx + rad, w - 1)
    y0 = max(cy - rad, 0)
    y1 = min(cy + rad, h - 1)
    if x0 > x1 or y0 > y1:
        return 0
    rad2 = 4 * rad * rad
    for yy in range(y0, y1 + 1):
        dy = 2 * yy + 1 - 2 * cy
        for xx in range(x0, x1 + 1):
            dx = 2 * xx + 1 - 2 * cx
            if dx * dx + dy * dy <= rad2:
                _put(buf, zbuf, yy * w + xx, z, color)
    return 0


def edge2(ax2, ay2, bx2, by2, px2, py2):
    return (bx2 - ax2) * (py2 - ay2) - (by2 - ay2) * (px2 - ax2)


def edge_side(e, ax2, ay2, bx2, by2):
    dy = by2 - ay2
    dx = bx2 - ax2
    if dy > 0:
        return 1 if e >= 0 else 0
    if dy == 0 and dx < 0:
        return 1 if e >= 0 else 0
    return 1 if e > 0 else 0


def triangle_cover(x0, y0, x1, y1, x2, y2, px, py, strict=False):
    """Top-left (or strict) coverage of pixel (px, py) by integer triangle."""
    ax2, ay2 = 2 * x0, 2 * y0
    bx2, by2 = 2 * x1, 2 * y1
    cx2, cy2 = 2 * x2, 2 * y2
    area = (bx2 - ax2) * (cy2 - ay2) - (by2 - ay2) * (cx2 - ax2)
    if area == 0:
        return False
    if area < 0:
        bx2, by2, cx2, cy2 = cx2, cy2, bx2, by2
    px2, py2 = 2 * px + 1, 2 * py + 1
    e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
    e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
    e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
    if strict:
        return e0 > 0 and e1 > 0 and e2 > 0
    return (edge_side(e0, ax2, ay2, bx2, by2)
            and edge_side(e1, bx2, by2, cx2, cy2)
            and edge_side(e2, cx2, cy2, ax2, ay2))


def fill_triangle(buf, zbuf, w, h, x0, y0, x1, y1, x2, y2, z, color, strict=False):
    if not all(_in_range(v) for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    if (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0) == 0:
        return 0
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py, strict=strict):
                _put(buf, zbuf, py * w + px, z, color)
    return 0


def fill_textured_triangle(buf, zbuf, w, h, x0, y0, x1, y1, x2, y2,
                           z, tex, tw, th,
                           u0, v0, u1, v1, u2, v2, a):
    """Affine UV, nearest texel, source-over alpha. Mirrors the SVL contract."""
    if w <= 0 or h <= 0 or w > 2048 or h > 2048:
        return -1
    if tw <= 0 or th <= 0 or tw > 256 or th > 256:
        return -1
    if not all(-2048 <= v <= 2048 for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if area2 == 0:
        return 0
    if area2 > 2000000:
        return 0
    if area2 < 0:
        x1, x2 = x2, x1
        y1, y2 = y2, y1
    u0 = min(max(u0, 0), tw - 1)
    v0 = min(max(v0, 0), th - 1)
    u1 = min(max(u1, 0), tw - 1)
    v1 = min(max(v1, 0), th - 1)
    u2 = min(max(u2, 0), tw - 1)
    v2 = min(max(v2, 0), th - 1)
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    den = 4 * area2
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py):
                idx = py * w + px
                if z < zbuf[idx]:
                    # Reuse the edge values from the coverage test.
                    ax2, ay2 = 2 * x0, 2 * y0
                    bx2, by2 = 2 * x1, 2 * y1
                    cx2, cy2 = 2 * x2, 2 * y2
                    px2, py2 = 2 * px + 1, 2 * py + 1
                    e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
                    e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
                    e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
                    u_num = u0 * e1 + u1 * e2 + u2 * e0
                    v_num = v0 * e1 + v1 * e2 + v2 * e0
                    tx = min(max(u_num // den, 0), tw - 1)
                    ty = min(max(v_num // den, 0), th - 1)
                    src = tex[ty * tw + tx]
                    r = (src >> 16) & 255
                    g = (src >> 8) & 255
                    b = src & 255
                    zbuf[idx] = z
                    buf[idx] = blend(buf[idx], r, g, b, a)
    return 0


def fill_line(buf, zbuf, w, h, x0, y0, x1, y1, z, color):
    if not all(_in_range(v) for v in (x0, y0, x1, y1)):
        return 0
    dx = abs(x1 - x0)
    dy = -abs(y1 - y0)
    sx = 1 if x1 >= x0 else -1
    sy = 1 if y1 >= y0 else -1
    err = dx + dy
    cx, cy = x0, y0
    while True:
        if 0 <= cx < w and 0 <= cy < h:
            _put(buf, zbuf, cy * w + cx, z, color)
        if cx == x1 and cy == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            cx += sx
        if e2 <= dx:
            err += dx
            cy += sy
    return 0


def fill_line3d(buf, zbuf, w, h, x0, y0, z0, x1, y1, z1, color):
    """3D line: screen-space endpoints with eye depths, 1/z depth (closer larger)."""
    if not all(_in_range(v) for v in (x0, y0, x1, y1)):
        return 0
    if z0 < 1 or z1 < 1 or z0 > 4096 or z1 > 4096:
        return 0
    minx, maxx = min(x0, x1), max(x0, x1)
    miny, maxy = min(y0, y1), max(y0, y1)
    if maxx < 0 or minx > w - 1 or maxy < 0 or miny > h - 1:
        return 0
    dx = abs(x1 - x0)
    dy = -abs(y1 - y0)
    sx = 1 if x1 >= x0 else -1
    sy = 1 if y1 >= y0 else -1
    steps = max(dx, -dy)
    if steps < 1:
        steps = 1
    iz0 = _inv_z(z0)
    iz1 = _inv_z(z1)
    err = dx + dy
    cx, cy = x0, y0
    k = 0
    while True:
        if 0 <= cx < w and 0 <= cy < h:
            iz = (iz0 * (steps - k) + iz1 * k) // steps
            idx = cy * w + cx
            if iz > zbuf[idx]:
                r, g, b, a = color
                buf[idx] = blend(buf[idx], r, g, b, a)
                zbuf[idx] = iz
        if cx == x1 and cy == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            cx += sx
        if e2 <= dx:
            err += dx
            cy += sy
        k += 1
    return 0


def render(scene, strict=False):
    w, h = int(scene["w"]), int(scene["h"])
    buf = [0] * (w * h)
    ops = [prim.get("op") for prim in scene.get("primitives", [])]
    is3d = any(op in ("triangle3d", "textured_triangle3d", "polygon3d",
                      "textured_polygon3d", "polygon3d_gouraud",
                      "textured_polygon3d_gouraud", "line3d") for op in ops)
    # 3D uses a 1/z depth buffer (larger = closer, zeroed = farthest);
    # 2D uses a plain depth buffer (smaller = closer, INT_MAX = farthest).
    zbuf = [0] * (w * h) if is3d else [MAX_DEPTH] * (w * h)
    bg = tuple(scene.get("background", [0, 0, 0]))
    for i in range(w * h):
        buf[i] = (bg[0] << 16) | (bg[1] << 8) | bg[2]
    tex_data = []
    tex_dims = []
    for t in scene.get("textures", []):
        tw, th = int(t["w"]), int(t["h"])
        if "pattern" in t:
            pat = t["pattern"]
            flat = _tex_pattern_flat(
                tw, th, int(pat["kind"]), pat["c1"], pat["c2"], int(pat.get("seed", 0)))
        else:
            flat = []
            for row in t["pixels"]:
                for r, g, b in row:
                    flat.append((int(r) << 16) | (int(g) << 8) | int(b))
        tex_data.append(flat)
        tex_dims.append((tw, th))
    for prim in scene.get("primitives", []):
        color = tuple(prim.get("color", [0, 0, 0, 255]))
        z = int(prim.get("z", 0))
        op = prim["op"]
        if op == "rect":
            fill_rect(buf, zbuf, w, h, prim["x"], prim["y"], prim["w"], prim["h"], z, color)
        elif op == "circle":
            fill_circle(buf, zbuf, w, h, prim["cx"], prim["cy"], prim["rad"], z, color)
        elif op == "triangle":
            fill_triangle(buf, zbuf, w, h, prim["x0"], prim["y0"], prim["x1"], prim["y1"],
                          prim["x2"], prim["y2"], z, color, strict=strict)
        elif op == "textured_triangle":
            ti = int(prim["tex"])
            tw, th = tex_dims[ti]
            fill_textured_triangle(
                buf, zbuf, w, h,
                prim["x0"], prim["y0"], prim["x1"], prim["y1"], prim["x2"], prim["y2"],
                z, tex_data[ti], tw, th,
                prim["u0"], prim["v0"], prim["u1"], prim["v1"], prim["u2"], prim["v2"],
                int(prim.get("a", 255)))
        elif op == "line":
            fill_line(buf, zbuf, w, h, prim["x0"], prim["y0"], prim["x1"], prim["y1"], z, color)
        elif op == "line3d":
            fill_line3d(buf, zbuf, w, h, prim["x0"], prim["y0"], int(prim["z0"]),
                        prim["x1"], prim["y1"], int(prim["z1"]), color)
        elif op == "triangle3d":
            fill_triangle3d(buf, zbuf, w, h,
                            prim["x0"], prim["y0"], prim["x1"], prim["y1"],
                            prim["x2"], prim["y2"],
                            int(prim["z0"]), int(prim["z1"]), int(prim["z2"]), color)
        elif op == "textured_triangle3d":
            ti = int(prim["tex"])
            tw, th = tex_dims[ti]
            tint = tuple(prim.get("tint", [255, 255, 255]))
            fill_textured_triangle3d(
                buf, zbuf, w, h,
                prim["x0"], prim["y0"], prim["x1"], prim["y1"], prim["x2"], prim["y2"],
                int(prim["z0"]), int(prim["z1"]), int(prim["z2"]),
                prim["u0"], prim["v0"], prim["u1"], prim["v1"], prim["u2"], prim["v2"],
                tex_data[ti], tw, th,
                tint[0], tint[1], tint[2], int(prim.get("a", 255)))
        elif op == "polygon3d":
            fill_polygon3d(buf, zbuf, w, h,
                           prim["xs"], prim["ys"], prim["zs"], int(prim["n"]), color)
        elif op == "textured_polygon3d":
            ti = int(prim["tex"])
            tw, th = tex_dims[ti]
            tint = tuple(prim.get("tint", [255, 255, 255]))
            fill_textured_polygon3d(
                buf, zbuf, w, h,
                prim["xs"], prim["ys"], prim["zs"],
                prim["us"], prim["vs"], int(prim["n"]),
                tex_data[ti], tw, th,
                tint[0], tint[1], tint[2], int(prim.get("a", 255)))
        elif op == "polygon3d_gouraud":
            fill_polygon3d_gouraud(
                buf, zbuf, w, h,
                prim["xs"], prim["ys"], prim["zs"], prim["cs"],
                int(prim["n"]), int(prim.get("a", 255)))
        elif op == "textured_polygon3d_gouraud":
            ti = int(prim["tex"])
            tw, th = tex_dims[ti]
            tint = tuple(prim.get("tint", [255, 255, 255]))
            fill_textured_polygon3d_gouraud(
                buf, zbuf, w, h,
                prim["xs"], prim["ys"], prim["zs"],
                prim["us"], prim["vs"], prim["cs"], int(prim["n"]),
                tex_data[ti], tw, th,
                tint[0], tint[1], tint[2], int(prim.get("a", 255)))
        else:
            raise ValueError(op)
    return [((p >> 16) & 255, (p >> 8) & 255, p & 255) for p in buf]


def fill_triangle3d_gouraud(buf, zbuf, w, h,
                            x0, y0, x1, y1, x2, y2,
                            z0, z1, z2,
                            r0, g0, b0, r1, g1, b1, r2, g2, b2, a):
    if w <= 0 or h <= 0 or w > 2048 or h > 2048:
        return -1
    if z0 <= 0 or z1 <= 0 or z2 <= 0:
        return 0
    if not all(-4096 <= v <= 4096 for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if area2 == 0:
        return 0
    if area2 < 0:
        x1, x2 = x2, x1
        y1, y2 = y2, y1
        z1, z2 = z2, z1
        r1, r2 = r2, r1
        g1, g2 = g2, g1
        b1, b2 = b2, b1
        area2 = -area2
    if area2 > 300000:
        return 0
    i0, i1, i2 = _inv_z(z0), _inv_z(z1), _inv_z(z2)
    maxi = max(i0, i1, i2)
    maxc = max(255, r0, g0, b0, r1, g1, b1, r2, g2, b2)
    if maxc * maxi * 4 * area2 > 300000000:
        return 0
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    den = 4 * area2
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py):
                idx = py * w + px
                ax2, ay2 = 2 * x0, 2 * y0
                bx2, by2 = 2 * x1, 2 * y1
                cx2, cy2 = 2 * x2, 2 * y2
                px2, py2 = 2 * px + 1, 2 * py + 1
                e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
                e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
                e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
                i_num = i0 * e1 + i1 * e2 + i2 * e0
                iz = i_num // den
                if iz > zbuf[idx]:
                    r_num = r0 * i0 * e1 + r1 * i1 * e2 + r2 * i2 * e0
                    g_num = g0 * i0 * e1 + g1 * i1 * e2 + g2 * i2 * e0
                    b_num = b0 * i0 * e1 + b1 * i1 * e2 + b2 * i2 * e0
                    r = _floor_div(r_num, i_num)
                    g = _floor_div(g_num, i_num)
                    b = _floor_div(b_num, i_num)
                    zbuf[idx] = iz
                    buf[idx] = blend(buf[idx], r, g, b, a)
    return 0


def fill_polygon3d_gouraud(buf, zbuf, w, h, xs, ys, zs, cs, n, a):
    if n < 3 or n > 32:
        return 0
    for i in range(n):
        if not (-4096 <= xs[i] <= 4096 and -4096 <= ys[i] <= 4096 and zs[i] > 0):
            return 0
    for i in range(1, n - 1):
        fill_triangle3d_gouraud(
            buf, zbuf, w, h,
            xs[0], ys[0], xs[i], ys[i], xs[i + 1], ys[i + 1],
            zs[0], zs[i], zs[i + 1],
            cs[0], cs[1], cs[2],
            cs[3 * i], cs[3 * i + 1], cs[3 * i + 2],
            cs[3 * i + 3], cs[3 * i + 4], cs[3 * i + 5],
            a)
    return 0


def fill_textured_triangle3d_gouraud(buf, zbuf, w, h,
                                    x0, y0, x1, y1, x2, y2,
                                    z0, z1, z2,
                                    u0, v0, u1, v1, u2, v2,
                                    r0, g0, b0, r1, g1, b1, r2, g2, b2,
                                    tex, tw, th, tr, tg, tb, a):
    if w <= 0 or h <= 0 or w > 2048 or h > 2048:
        return -1
    if tw <= 0 or th <= 0 or tw > 256 or th > 256:
        return -1
    if z0 <= 0 or z1 <= 0 or z2 <= 0:
        return 0
    if not all(-4096 <= v <= 4096 for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if area2 == 0:
        return 0
    if area2 < 0:
        x1, x2 = x2, x1
        y1, y2 = y2, y1
        z1, z2 = z2, z1
        u1, u2 = u2, u1
        v1, v2 = v2, v1
        r1, r2 = r2, r1
        g1, g2 = g2, g1
        b1, b2 = b2, b1
        area2 = -area2
    if area2 > 300000:
        return 0
    i0, i1, i2 = _inv_z(z0), _inv_z(z1), _inv_z(z2)
    maxu = max(_abs(u0), _abs(u1), _abs(u2))
    maxv = max(_abs(v0), _abs(v1), _abs(v2))
    maxi = max(i0, i1, i2)
    maxc = max(255, r0, g0, b0, r1, g1, b1, r2, g2, b2)
    if maxu * maxi * 4 * area2 > 300000000:
        return 0
    if maxv * maxi * 4 * area2 > 300000000:
        return 0
    if maxc * maxi * 4 * area2 > 300000000:
        return 0
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    den = 4 * area2
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py):
                idx = py * w + px
                ax2, ay2 = 2 * x0, 2 * y0
                bx2, by2 = 2 * x1, 2 * y1
                cx2, cy2 = 2 * x2, 2 * y2
                px2, py2 = 2 * px + 1, 2 * py + 1
                e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
                e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
                e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
                i_num = i0 * e1 + i1 * e2 + i2 * e0
                iz = i_num // den
                if iz > zbuf[idx]:
                    u_num = u0 * i0 * e1 + u1 * i1 * e2 + u2 * i2 * e0
                    v_num = v0 * i0 * e1 + v1 * i1 * e2 + v2 * i2 * e0
                    r_num = r0 * i0 * e1 + r1 * i1 * e2 + r2 * i2 * e0
                    g_num = g0 * i0 * e1 + g1 * i1 * e2 + g2 * i2 * e0
                    b_num = b0 * i0 * e1 + b1 * i1 * e2 + b2 * i2 * e0
                    u = _floor_div(u_num, i_num)
                    v = _floor_div(v_num, i_num)
                    r = _floor_div(r_num, i_num)
                    g = _floor_div(g_num, i_num)
                    b = _floor_div(b_num, i_num)
                    tx = _mod_pos(u, tw)
                    ty = _mod_pos(v, th)
                    src = tex[ty * tw + tx]
                    sr = (((src >> 16) * r) // 255 * tr) // 255
                    sg = ((((src >> 8) & 255) * g) // 255 * tg) // 255
                    sb = (((src & 255) * b) // 255 * tb) // 255
                    zbuf[idx] = iz
                    buf[idx] = blend(buf[idx], sr, sg, sb, a)
    return 0


def fill_textured_polygon3d_gouraud(buf, zbuf, w, h, xs, ys, zs, us, vs, cs, n,
                                   tex, tw, th, tr, tg, tb, a):
    if n < 3 or n > 32:
        return 0
    for i in range(n):
        if not (-4096 <= xs[i] <= 4096 and -4096 <= ys[i] <= 4096 and zs[i] > 0):
            return 0
    for i in range(1, n - 1):
        fill_textured_triangle3d_gouraud(
            buf, zbuf, w, h,
            xs[0], ys[0], xs[i], ys[i], xs[i + 1], ys[i + 1],
            zs[0], zs[i], zs[i + 1],
            us[0], vs[0], us[i], vs[i], us[i + 1], vs[i + 1],
            cs[0], cs[1], cs[2],
            cs[3 * i], cs[3 * i + 1], cs[3 * i + 2],
            cs[3 * i + 3], cs[3 * i + 4], cs[3 * i + 5],
            tex, tw, th, tr, tg, tb, a)
    return 0


def triangle_has_ties(x0, y0, x1, y1, x2, y2, w, h):
    """True if some pixel center lies exactly on a triangle edge."""
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    for py in range(max(miny, 0), min(maxy - 1, h - 1) + 1):
        for px in range(max(minx, 0), min(maxx - 1, w - 1) + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py, strict=True) != \
               triangle_cover(x0, y0, x1, y1, x2, y2, px, py, strict=False):
                return True
    return False

# ---------------------------------------------------------------- 3D (psx/ps3-style)
#
# The 3D path mirrors gfx.svl exactly: screen-space vertices, positive eye
# depth in centimetres, 1/z linear-in-screen interpolation, perspective-correct
# UVs, integer fixed-point 1024/z, and the same top-left triangle coverage.

def _abs(v: int) -> int:
    return -v if v < 0 else v


def _mod_pos(a: int, m: int) -> int:
    r = a % m
    return r + m if r < 0 else r


def _floor_div(a: int, b: int) -> int:
    return a // b  # Python floor division, b > 0


def _inv_z(z: int) -> int:
    return (1024 + z // 2) // z


def _mixc(c1, c2, t):
    """Packed-colour mix at t 0..255 (255 = c1), round-half-up."""
    r = (c1[0] * t + c2[0] * (255 - t) + 127) // 255
    g = (c1[1] * t + c2[1] * (255 - t) + 127) // 255
    b = (c1[2] * t + c2[2] * (255 - t) + 127) // 255
    return (r, g, b)


def _shade(c, f):
    return _mixc(c, (0, 0, 0), f)


def _tint(c, f):
    return _mixc(c, (255, 255, 255), f)


def _hash2(x, y, seed):
    h = (x * 73 + y * 151 + seed * 17) % 1000003
    h = (h * 1103 + 12345) % 32768
    h = (h * 1103 + 12345) % 32768
    h = (h * 1103 + 12345) % 32768
    return h


def _tex_pattern_flat(w: int, h: int, kind: int, c1, c2, seed: int):
    out = []
    for y in range(h):
        for x in range(w):
            if kind >= 7:
                v = c1
                if kind == 7:
                    # Tile floor: 32px tiles, 2px grout, per-tile tone,
                    # speckle, and a 1px bevel on the top/left edges.
                    tx, ty = x // 32, y // 32
                    gx, gy = x % 32, y % 32
                    if gx < 2 or gy < 2:
                        v = c2
                    else:
                        tone = _hash2(tx, ty, seed) % 5
                        if tone == 0:
                            v = _shade(c1, 238)
                        elif tone == 1:
                            v = _shade(c1, 214)
                        elif tone == 2:
                            v = c1
                        elif tone == 3:
                            v = _tint(c1, 18)
                        else:
                            v = _mixc(c1, c2, 26)
                        h2 = _hash2(x, y, seed + 101)
                        if h2 % 137 == 0:
                            v = _shade(c1, 160)
                        if h2 % 251 == 0:
                            v = _mixc(c1, c2, 110)
                        if gx == 2 and gy >= 2:
                            v = _tint(v, 46)
                        if gy == 29 and gx <= 29:
                            v = _shade(v, 190)
                elif kind == 8:
                    # Brick wall: 16x10 running bond, 2px mortar, per-brick
                    # tone, speckle, and a soft top-edge shadow.
                    row = y // 10
                    off = (row % 2) * 8
                    bx = (x + off) // 16
                    lx = (x + off) % 16
                    ly = y % 10
                    if lx < 2 or ly < 2:
                        v = c2
                    else:
                        tone = _hash2(bx, row, seed) % 4
                        if tone == 0:
                            v = _shade(c1, 232)
                        elif tone == 1:
                            v = c1
                        elif tone == 2:
                            v = _shade(c1, 206)
                        else:
                            v = _tint(c1, 22)
                        h2 = _hash2(x, y, seed + 77)
                        if h2 % 149 == 0:
                            v = _shade(c1, 170)
                        if h2 % 277 == 0:
                            v = _tint(c1, 60)
                        if lx == 2 and ly >= 2:
                            v = _shade(v, 225)
                elif kind == 9:
                    # Ceiling panel: 32px panels, 2px seam, per-panel tone,
                    # and a dark dimple at each interior corner.
                    px, py = x // 32, y // 32
                    gx, gy = x % 32, y % 32
                    if gx < 2 or gy < 2:
                        v = c2
                    else:
                        tone = _hash2(px, py, seed) % 4
                        if tone == 0:
                            v = _shade(c1, 236)
                        elif tone == 1:
                            v = c1
                        elif tone == 2:
                            v = _tint(c1, 16)
                        else:
                            v = _shade(c1, 210)
                        left = 1 if (gx == 2 or gx == 29) else 0
                        top = 1 if (gy == 2 or gy == 29) else 0
                        if left * top == 1:
                            v = _mixc(v, c2, 120)
                elif kind == 10:
                    # Wood planks: 24px boards, 96px staggered vertical
                    # joints, per-board tone, and horizontal grain.
                    row = y // 24
                    ly = y % 24
                    off = (row % 2) * 48
                    plank = (x + off) // 96
                    lx = (x + off) % 96
                    if ly < 2 or lx < 2 or lx >= 94:
                        v = c2
                    else:
                        tone = _hash2(plank, row, seed) % 4
                        if tone == 0:
                            v = _shade(c1, 236)
                        elif tone == 1:
                            v = c1
                        elif tone == 2:
                            v = _tint(c1, 14)
                        else:
                            v = _mixc(c1, c2, 22)
                        g = (x * 73 + row * 151 + seed * 17) % 100
                        if g < 7:
                            v = _shade(v, 205)
                        if g > 93:
                            v = _tint(v, 70)
                        h2 = _hash2(x, y, seed + 31)
                        if h2 % 173 == 0:
                            v = _shade(v, 185)
                        if h2 % 263 == 0:
                            v = _tint(v, 55)
                elif kind == 11:
                    # Concrete: fine mottle, form line every 64px, stains,
                    # and aggregate specks.
                    h = _hash2(x, y, seed)
                    if h % 100 < 5:
                        v = _shade(c1, 205)
                    if h % 100 > 95:
                        v = _tint(c1, 28)
                    if x % 64 == 0:
                        v = _shade(v, 235)
                    h2 = _hash2(x, y, seed + 9)
                    if h2 % 97 == 0:
                        v = _mixc(v, c2, 42)
                    if h2 % 997 == 0:
                        v = _mixc(v, c2, 120)
                    if h2 % 1201 == 0:
                        v = _tint(v, 80)
                elif kind == 12:
                    # Carpet: 2px directional weave, 8px tonal patches,
                    # and rare fiber specks.
                    if x % 4 < 2:
                        v = _mixc(c1, c2, 18)
                    tone = _hash2(x // 8, y // 8, seed) % 3
                    if tone == 1:
                        v = _tint(v, 10)
                    elif tone == 2:
                        v = _shade(v, 12)
                    h2 = _hash2(x, y, seed + 5)
                    if h2 % 997 == 0:
                        v = _mixc(v, c2, 120)
                    if h2 % 1409 == 0:
                        v = _mixc(v, c1, 160)
                elif kind == 13:
                    # Marble: 6px cloudy tonal cells, 16px-cell diagonal veins
                    # with a dark core and light edge, polish bands, specks.
                    bx, by = x // 6, y // 6
                    h = _hash2(bx, by, seed)
                    tone = h % 4
                    if tone == 0:
                        v = _shade(c1, 246)
                    elif tone == 1:
                        v = c1
                    elif tone == 2:
                        v = _tint(c1, 12)
                    else:
                        v = _mixc(c1, c2, 18)
                    cx, cy = x // 16, y // 16
                    ch = _hash2(cx, cy, seed + 17)
                    off = ch % 17
                    d = (x * 5 + y * 3 + off) % 23
                    if d == 0:
                        v = _mixc(v, c2, 200)
                    if d == 1:
                        v = _mixc(v, c2, 120)
                    if d == 22:
                        v = _tint(v, 90)
                    h2 = _hash2(x, y, seed + 41)
                    if h2 % 211 == 0:
                        v = _mixc(v, c2, 140)
                    if h2 % 419 == 0:
                        v = _tint(v, 120)
                    if x % 32 == 0:
                        v = _tint(v, 70)
                    if y % 32 == 0:
                        v = _shade(v, 240)
                elif kind == 14:
                    # Terrazzo: 6px chips in seven tones on a 1px dark binder.
                    gx, gy = x % 6, y % 6
                    binder = 1 if (gx == 0 or gy == 0) else 0
                    if binder:
                        v = _shade(c2, 225)
                    else:
                        chip = _hash2(x // 6, y // 6, seed)
                        tone = chip % 7
                        if tone == 0:
                            v = _shade(c1, 244)
                        elif tone == 1:
                            v = c1
                        elif tone == 2:
                            v = _tint(c1, 16)
                        elif tone == 3:
                            v = _shade(c1, 220)
                        elif tone == 4:
                            v = _mixc(c1, c2, 110)
                        elif tone == 5:
                            v = _mixc(c1, c2, 190)
                        else:
                            v = _tint(c1, 42)
                        h2 = _hash2(x, y, seed + 53)
                        if h2 % 181 == 0:
                            v = _mixc(v, c2, 170)
                        if h2 % 331 == 0:
                            v = _tint(v, 130)
                elif kind == 15:
                    # Corrugated metal: 32px panel tone, 8px vertical ribs,
                    # 2px seams every 32px, rivets, scratches.
                    px, py = x // 32, y // 32
                    h = _hash2(px, py, seed)
                    tone = h % 3
                    if tone == 0:
                        v = _shade(c1, 238)
                    elif tone == 1:
                        v = c1
                    else:
                        v = _tint(c1, 14)
                    lx = x % 8
                    if lx == 0:
                        v = _tint(v, 70)
                    if lx == 1:
                        v = _shade(v, 235)
                    if lx == 7:
                        v = _shade(v, 245)
                    seam = y % 32
                    if seam < 2:
                        v = _shade(v, 225)
                    rx, ry = x % 32, y % 32
                    if rx == 4:
                        if ry == 4:
                            v = _mixc(v, c2, 170)
                    if rx == 27:
                        if ry == 27:
                            v = _mixc(v, c2, 170)
                    h2 = _hash2(x, y, seed + 71)
                    if h2 % 509 == 0:
                        v = _mixc(v, c2, 180)
                    if h2 % 701 == 0:
                        v = _tint(v, 120)
                elif kind == 16:
                    # Curtain fabric: 16px vertical folds, 2px weave, stains,
                    # and fibers.
                    fold = x // 16
                    lx = x % 16
                    fh = _hash2(fold, y // 64, seed)
                    tone = fh % 3
                    if tone == 0:
                        v = _shade(c1, 242)
                    elif tone == 1:
                        v = c1
                    else:
                        v = _tint(c1, 16)
                    if lx == 2:
                        v = _tint(v, 90)
                    if lx == 3:
                        v = _tint(v, 55)
                    if lx == 12:
                        v = _shade(v, 225)
                    if lx == 13:
                        v = _shade(v, 245)
                    if y % 4 < 2:
                        v = _mixc(v, c2, 10)
                    h2 = _hash2(x // 24, y // 24, seed + 31)
                    if h2 % 11 == 0:
                        v = _shade(v, 235)
                    if h2 % 13 == 0:
                        v = _tint(v, 110)
                    h3 = _hash2(x, y, seed + 67)
                    if h3 % 701 == 0:
                        v = _mixc(v, c2, 180)
                    if h3 % 997 == 0:
                        v = _tint(v, 140)
                elif kind == 17:
                    # Gravel: 4px pebbles in five tones with lit top/left and
                    # shaded bottom/right edges, grain, and crevices.
                    px, py = x // 4, y // 4
                    h = _hash2(px, py, seed)
                    tone = h % 5
                    if tone == 0:
                        v = _shade(c1, 240)
                    elif tone == 1:
                        v = c1
                    elif tone == 2:
                        v = _tint(c1, 18)
                    elif tone == 3:
                        v = _mixc(c1, c2, 120)
                    else:
                        v = _shade(c1, 214)
                    lx, ly = x % 4, y % 4
                    if lx < 2:
                        v = _tint(v, 60)
                    if ly >= 2:
                        v = _shade(v, 220)
                    h2 = _hash2(x, y, seed + 71)
                    if h2 % 113 == 0:
                        v = _mixc(v, c2, 150)
                    if h2 % 223 == 0:
                        v = _tint(v, 140)
                    h3 = _hash2(x // 2, y // 2, seed + 97)
                    if h3 % 29 == 0:
                        v = _shade(v, 210)
                elif kind == 18:
                    # Roof shingles: 16x8 staggered rows, 2px seams, a 1px
                    # bottom shadow, per-shingle tone, and granular specks.
                    row = y // 8
                    off = (row % 2) * 8
                    sx = (x + off) // 16
                    lx = (x + off) % 16
                    ly = y % 8
                    seam = 1 if (lx < 2 or ly < 2) else 0
                    if seam:
                        v = c2
                    else:
                        h = _hash2(sx, row, seed)
                        tone = h % 4
                        if tone == 0:
                            v = _shade(c1, 236)
                        elif tone == 1:
                            v = c1
                        elif tone == 2:
                            v = _shade(c1, 212)
                        else:
                            v = _tint(c1, 20)
                        if lx == 2:
                            v = _tint(v, 80)
                        if ly == 7:
                            v = _shade(v, 240)
                        h2 = _hash2(x, y, seed + 43)
                        if h2 % 191 == 0:
                            v = _mixc(v, c2, 160)
                        if h2 % 307 == 0:
                            v = _tint(v, 120)
            else:
                pick = 1
                if kind == 1:
                    pick = 1 if (((x >> 2) + (y >> 2)) % 2) == 0 else 2
                elif kind == 2:
                    off = (y >> 3) % 2 * 4
                    if (y % 8) == 0 or (x + off) % 16 == 0:
                        pick = 2
                elif kind == 3:
                    if x % 8 == 0 or y % 8 == 0:
                        pick = 2
                elif kind == 4:
                    pick = 1 if (x * 73 + y * 151 + seed * 17) % 4 < 2 else 2
                elif kind == 5:
                    pick = 1 if ((x + y) >> 3) % 2 == 0 else 2
                elif kind == 6:
                    if y % 16 == 0:
                        pick = 2
                    elif (x * 73 + y * 151 + seed * 17) % 5 == 0:
                        pick = 2
                c = c1 if pick == 1 else c2
                v = c
            out.append((int(v[0]) << 16) | (int(v[1]) << 8) | int(v[2]))
    return out


def fill_triangle3d(buf, zbuf, w, h,
                   x0, y0, x1, y1, x2, y2,
                   z0, z1, z2, color):
    if not all(-4096 <= v <= 4096 for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    if z0 <= 0 or z1 <= 0 or z2 <= 0:
        return 0
    area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if area2 == 0:
        return 0
    if area2 < 0:
        x1, x2 = x2, x1
        y1, y2 = y2, y1
        z1, z2 = z2, z1
        area2 = -area2
    if area2 > 300000:
        return 0
    i0, i1, i2 = _inv_z(z0), _inv_z(z1), _inv_z(z2)
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    den = 4 * area2
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py):
                idx = py * w + px
                ax2, ay2 = 2 * x0, 2 * y0
                bx2, by2 = 2 * x1, 2 * y1
                cx2, cy2 = 2 * x2, 2 * y2
                px2, py2 = 2 * px + 1, 2 * py + 1
                e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
                e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
                e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
                iz = (i0 * e1 + i1 * e2 + i2 * e0) // den
                if iz > zbuf[idx]:
                    zbuf[idx] = iz
                    buf[idx] = blend(buf[idx], *color)
    return 0


def fill_textured_triangle3d(buf, zbuf, w, h,
                            x0, y0, x1, y1, x2, y2,
                            z0, z1, z2,
                            u0, v0, u1, v1, u2, v2,
                            tex, tw, th, tr, tg, tb, a):
    if w <= 0 or h <= 0 or w > 2048 or h > 2048:
        return -1
    if tw <= 0 or th <= 0 or tw > 256 or th > 256:
        return -1
    if not all(-4096 <= v <= 4096 for v in (x0, y0, x1, y1, x2, y2)):
        return 0
    if z0 <= 0 or z1 <= 0 or z2 <= 0:
        return 0
    area2 = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
    if area2 == 0:
        return 0
    if area2 < 0:
        x1, x2 = x2, x1
        y1, y2 = y2, y1
        z1, z2 = z2, z1
        u1, u2 = u2, u1
        v1, v2 = v2, v1
        area2 = -area2
    if area2 > 300000:
        return 0
    i0, i1, i2 = _inv_z(z0), _inv_z(z1), _inv_z(z2)
    maxu = max(_abs(u0), _abs(u1), _abs(u2))
    maxv = max(_abs(v0), _abs(v1), _abs(v2))
    maxi = max(i0, i1, i2)
    if maxu * maxi * area2 > 300000000 or maxv * maxi * area2 > 300000000:
        return 0
    minx, maxx = min(x0, x1, x2), max(x0, x1, x2)
    miny, maxy = min(y0, y1, y2), max(y0, y1, y2)
    px0, px1 = max(minx, 0), min(maxx - 1, w - 1)
    py0, py1 = max(miny, 0), min(maxy - 1, h - 1)
    if px0 > px1 or py0 > py1:
        return 0
    den = 4 * area2
    for py in range(py0, py1 + 1):
        for px in range(px0, px1 + 1):
            if triangle_cover(x0, y0, x1, y1, x2, y2, px, py):
                idx = py * w + px
                ax2, ay2 = 2 * x0, 2 * y0
                bx2, by2 = 2 * x1, 2 * y1
                cx2, cy2 = 2 * x2, 2 * y2
                px2, py2 = 2 * px + 1, 2 * py + 1
                e0 = edge2(ax2, ay2, bx2, by2, px2, py2)
                e1 = edge2(bx2, by2, cx2, cy2, px2, py2)
                e2 = edge2(cx2, cy2, ax2, ay2, px2, py2)
                i_num = i0 * e1 + i1 * e2 + i2 * e0
                iz = i_num // den
                if iz > zbuf[idx]:
                    u_num = u0 * i0 * e1 + u1 * i1 * e2 + u2 * i2 * e0
                    v_num = v0 * i0 * e1 + v1 * i1 * e2 + v2 * i2 * e0
                    u = _floor_div(u_num, i_num)
                    v = _floor_div(v_num, i_num)
                    tx = _mod_pos(u, tw)
                    ty = _mod_pos(v, th)
                    src = tex[ty * tw + tx]
                    sr = ((src >> 16) * tr) // 255
                    sg = (((src >> 8) & 255) * tg) // 255
                    sb = ((src & 255) * tb) // 255
                    zbuf[idx] = iz
                    buf[idx] = blend(buf[idx], sr, sg, sb, a)
    return 0


def fill_polygon3d(buf, zbuf, w, h, xs, ys, zs, n, color):
    if n < 3 or n > 32:
        return 0
    for i in range(n):
        if not (-4096 <= xs[i] <= 4096 and -4096 <= ys[i] <= 4096 and zs[i] > 0):
            return 0
    for i in range(1, n - 1):
        fill_triangle3d(buf, zbuf, w, h,
                       xs[0], ys[0], xs[i], ys[i], xs[i + 1], ys[i + 1],
                       zs[0], zs[i], zs[i + 1], color)
    return 0


def fill_textured_polygon3d(buf, zbuf, w, h, xs, ys, zs, us, vs, n,
                           tex, tw, th, tr, tg, tb, a):
    if n < 3 or n > 32:
        return 0
    for i in range(n):
        if not (-4096 <= xs[i] <= 4096 and -4096 <= ys[i] <= 4096 and zs[i] > 0):
            return 0
    for i in range(1, n - 1):
        fill_textured_triangle3d(
            buf, zbuf, w, h,
            xs[0], ys[0], xs[i], ys[i], xs[i + 1], ys[i + 1],
            zs[0], zs[i], zs[i + 1],
            us[0], vs[0], us[i], vs[i], us[i + 1], vs[i + 1],
            tex, tw, th, tr, tg, tb, a)
    return 0