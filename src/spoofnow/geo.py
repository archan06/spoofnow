"""Route maths. Points are [lon, lat], the GeoJSON / MapLibre order."""

import bisect
import math
import random

EARTH_R = 6371008.8

# How each way of travelling moves. accel_s: seconds from standstill to cruise. turn_slow: how much a 90° turn cuts
# the speed. turn_stop: chance of stopping at a sharp corner (crossing, stop sign, light). stop_s: how long a stop
# lasts. stop_every: average metres between stops on straight road (lights, crossings, a pause to check a phone).
MODES = {
    "walk": {"accel_s": 2, "turn_slow": 0.15, "turn_stop": 0.25, "stop_s": (3, 15), "stop_every": 600},
    "cycle": {"accel_s": 6, "turn_slow": 0.5, "turn_stop": 0.35, "stop_s": (4, 25), "stop_every": 900},
    "drive": {"accel_s": 10, "turn_slow": 0.7, "turn_stop": 0.5, "stop_s": (5, 40), "stop_every": 700},
}
FAST_ROAD_KMH = 70
DT = 0.25  # simulation step, seconds; output is one point per second


def dist(a, b) -> float:
    """Great-circle distance in metres."""
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_R * math.asin(math.sqrt(h))


def bearing(a, b) -> float:
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    y = math.sin(lon2 - lon1) * math.cos(lat2)
    x = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(lon2 - lon1)
    return math.degrees(math.atan2(y, x))


def offset(p, east_m: float, north_m: float):
    return [p[0] + east_m / (111_320 * max(math.cos(math.radians(p[1])), 1e-6)), p[1] + north_m / 111_320]


def simulate(coords, speed_kmh: float, mode: str = "walk", road_kmh=None, rng=random):
    """One [lon, lat, speed m/s] per second along the polyline, moving like a person or car would: speeds up and
    slows down gradually, eases into turns, stops at some corners and lights, and drifts about ±7% around its cruise
    speed. With road_kmh (one speed per segment, e.g. OSRM's), faster roads go faster while the trip still averages
    about speed_kmh."""
    m = MODES.get(mode, MODES["walk"])
    cum = [0.0]
    for a, b in zip(coords, coords[1:]):
        cum.append(cum[-1] + dist(a, b))
    total, v0 = cum[-1], speed_kmh / 3.6
    if total < 0.01:
        return [[*coords[-1][:2], 0.0]]

    cruise = [v0] * (len(coords) - 1)
    if road_kmh and len(road_kmh) == len(cruise):
        mean = sum(r * (cum[i + 1] - cum[i]) for i, r in enumerate(road_kmh)) / total
        if mean > 0:
            cruise = [v0 * min(max(r / mean, 0.4), 1.8) for r in road_kmh]
    accel = v0 / m["accel_s"]
    decel = accel * 1.5
    creep = min(0.5, v0 * 0.3)  # floor while braking, so a stop is actually reached

    def fast(pos):  # no lights or stop signs on highways
        return bool(road_kmh) and len(road_kmh) == len(cruise) and road_kmh[
            min(bisect.bisect_right(cum, pos) - 1, len(cruise) - 1)] >= FAST_ROAD_KMH

    # (position m, max speed m/s there, seconds to wait there)
    caps = []
    for i in range(1, len(coords) - 1):
        turn = abs((bearing(coords[i], coords[i + 1]) - bearing(coords[i - 1], coords[i]) + 180) % 360 - 180)
        if turn > 15:
            v = min(cruise[i - 1], cruise[i])
            caps.append((cum[i], v * max(0.2, 1 - m["turn_slow"] * min(turn, 120) / 90), 0.0))
        if turn > 45 and 30 < cum[i] < total - 30 and not fast(cum[i]) and rng.random() < m["turn_stop"]:
            caps.append((cum[i], 0.0, rng.uniform(*m["stop_s"])))
    s = rng.expovariate(1 / m["stop_every"])
    while s < total - 30:
        if s > 30 and not fast(s):
            caps.append((s, 0.0, rng.uniform(*m["stop_s"])))
        s += rng.expovariate(1 / m["stop_every"])
    caps.append((total, 0.0, 0.0))
    caps.sort()

    seg = 0

    def point(s):
        nonlocal seg
        while seg < len(cruise) - 1 and cum[seg + 1] <= s:
            seg += 1
        a, b, d = coords[seg], coords[seg + 1], cum[seg + 1] - cum[seg]
        t = (s - cum[seg]) / d if d else 0.0
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

    out = [[*point(0.0), 0.0]]
    s = v = wait = 0.0
    k, wob = 0, 1.0
    for _ in range(int(total / creep) + 100_000):  # can't hang; a trip always ends well before this
        for _ in range(int(1 / DT)):
            if wait > 0:
                wait -= DT
                continue
            target = cruise[seg] * wob
            for j in range(k, len(caps)):  # no caps[k:] slice: that copies the list every step
                cs, cv, _w = caps[j]
                if cs - s > v * v / (2 * decel) + 5:
                    break  # caps are sorted; anything further is out of braking range
                target = min(target, math.sqrt(cv * cv + 2 * decel * max(cs - s - v * DT, 0)))
            v = min(target, v + accel * DT) if target > v else max(target, v - decel * DT)
            v = max(v, creep)
            s += v * DT
            while k < len(caps) and caps[k][0] <= s:
                cs, cv, w = caps[k]
                k += 1
                if cv == 0:
                    s, v, wait = cs, 0.0, w
                    break
            if s >= total:
                break
        out.append([*point(min(s, total)), 0.0 if wait > 0 or s >= total else v])
        if s >= total:
            break
        wob = min(1.2, max(0.8, wob + (1 - wob) / 15 + 0.07 * math.sqrt(2 / 15) * rng.gauss(0, 1)))
    return out


class Drift:
    """GPS error that wanders slowly, the way a real receiver's does, and stays within `metres` of the true point.
    (A fresh random offset every second makes the dot zigzag, which looks fake.)"""

    def __init__(self, metres: float, rng=random):
        self.r, self.rng, self.x, self.y = metres, rng, 0.0, 0.0

    def __call__(self, p):
        k, sd = 1 / 20, self.r / 2  # ~20 s to wander, typical size half the radius
        self.x += -k * self.x + sd * math.sqrt(2 * k) * self.rng.gauss(0, 1)
        self.y += -k * self.y + sd * math.sqrt(2 * k) * self.rng.gauss(0, 1)
        n = math.hypot(self.x, self.y)
        if n > self.r:
            self.x, self.y = self.x * self.r / n, self.y * self.r / n
        return offset(p, self.x, self.y)
