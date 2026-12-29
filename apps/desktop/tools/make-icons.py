#!/usr/bin/env python3
"""生成 Nexora 桌面图标：assets/icon.png (256x256) 与多尺寸 assets/icon.ico。仅用标准库。"""
import math, os, struct, zlib

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets")
SS = 4  # 超采样

def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))

def in_round_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def dist_seg(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    L = dx * dx + dy * dy
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / L))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

def render(size):
    n = size * SS
    acc = [[0.0, 0.0, 0.0, 0.0] for _ in range(size * size)]
    top, bot = (0x2F, 0x7B, 0xF6), (0x12, 0x2A, 0x6B)
    accent = (0x3D, 0xE0, 0xC2)
    m = n * 0.04
    rad = n * 0.22
    # N 字母笔画（归一化坐标）
    strokes = [(0.30, 0.72, 0.30, 0.28), (0.30, 0.28, 0.70, 0.72), (0.70, 0.72, 0.70, 0.28)]
    w = n * 0.085
    for yy in range(n):
        for xx in range(n):
            x, y = xx + 0.5, yy + 0.5
            if not in_round_rect(x, y, m, m, n - m, n - m, rad):
                continue
            col = lerp(top, bot, y / n)
            for (ax, ay, bx, by) in strokes:
                if dist_seg(x, y, ax * n, ay * n, bx * n, by * n) <= w / 2:
                    col = (255, 255, 255)
                    break
            # 右上角节点圆点（电路/积木意象）
            if math.hypot(x - 0.76 * n, y - 0.24 * n) <= n * 0.075:
                col = accent
            i = (yy // SS) * size + (xx // SS)
            a = acc[i]
            a[0] += col[0]; a[1] += col[1]; a[2] += col[2]; a[3] += 255
    px = bytearray()
    total = SS * SS
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r, g, b, a = acc[y * size + x]
            if a == 0:
                row += bytes(4)
            else:
                cov = a / 255
                row += bytes([int(round(r / cov)), int(round(g / cov)), int(round(b / cov)), int(round(a / total))])
        rows.append(bytes(row))
    return b"".join(rows)

def png(size, raw):
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")

def bmp_entry(size, raw):
    # 32bpp BGRA，自底向上，附带 1bpp AND 掩码
    hdr = struct.pack("<IiiHHIIiiII", 40, size, size * 2, 1, 32, 0, 0, 0, 0, 0, 0)
    pix = bytearray()
    stride = size * 4 + 1
    for y in range(size - 1, -1, -1):
        row = raw[y * stride + 1:(y + 1) * stride]
        for x in range(size):
            r, g, b, a = row[x * 4:x * 4 + 4]
            pix += bytes([b, g, r, a])
    mask_stride = ((size + 31) // 32) * 4
    mask = bytearray()
    for y in range(size - 1, -1, -1):
        row = raw[y * stride + 1:(y + 1) * stride]
        bits = bytearray(mask_stride)
        for x in range(size):
            if row[x * 4 + 3] == 0:
                bits[x // 8] |= 0x80 >> (x % 8)
        mask += bits
    return hdr + bytes(pix) + bytes(mask)

def main():
    os.makedirs(OUT, exist_ok=True)
    sizes = [16, 32, 48, 64, 128, 256]
    images = {}
    for s in sizes:
        raw = render(s)
        images[s] = png(s, raw) if s == 256 else bmp_entry(s, raw)
        if s == 256:
            with open(os.path.join(OUT, "icon.png"), "wb") as f:
                f.write(png(s, raw))
    out = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries, data = b"", b""
    for s in sizes:
        d = images[s]
        dim = 0 if s == 256 else s
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(d), offset)
        offset += len(d)
        data += d
    with open(os.path.join(OUT, "icon.ico"), "wb") as f:
        f.write(out + entries + data)
    print("wrote", os.path.abspath(OUT))

if __name__ == "__main__":
    main()
