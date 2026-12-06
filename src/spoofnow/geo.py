"""Route maths. Points are [lon, lat], the GeoJSON / MapLibre order."""

import math
import random

EARTH_R = 6371008.8


def dist(a, b) -> float:
    """Great-circle distance in metres."""
    lon1, lat1, lon2, lat2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * EARTH_R * math.asin(math.sqrt(h))


def interpolate(coords, step: float):
    """Points every `step` metres along the polyline, always ending on its last point."""
    if step <= 0:
        raise ValueError("step must be positive")
    out = [list(coords[0])]
    carry = 0.0  # metres from the last emitted point to the start of the current segment
    for a, b in zip(coords, coords[1:]):
        d = dist(a, b)
        pos = step - carry
        while pos <= d:
            t = pos / d
            out.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
            pos += step
        carry = d - (pos - step)
    if dist(out[-1], coords[-1]) > 0.01:
        out.append(list(coords[-1]))
    return out


def jitter(p, metres: float):
    """Move p by a random offset of up to `metres`."""
    r, theta = metres * math.sqrt(random.random()), random.uniform(0, 2 * math.pi)
    dlat = r * math.cos(theta) / 111_320
    dlon = r * math.sin(theta) / (111_320 * max(math.cos(math.radians(p[1])), 1e-6))
    return [p[0] + dlon, p[1] + dlat]
