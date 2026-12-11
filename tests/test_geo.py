import math
import random

from spoofnow import geo

NORTH_2KM = [[0.0, 0.0], [0.0, 0.018]]


def test_simulate_starts_and_ends_on_the_route_and_holds_the_set_speed():
    pts = geo.simulate(NORTH_2KM, 36, "drive", rng=random.Random(1))  # 10 m/s
    assert pts[0][:2] == NORTH_2KM[0] and pts[-1][:2] == NORTH_2KM[-1]
    assert pts[0][2] == 0 and pts[-1][2] == 0
    assert max(p[2] for p in pts) <= 10.01  # a set speed is never exceeded
    assert sum(1 for p in pts if abs(p[2] - 10) < 0.01) > 0.8 * len(pts)  # and held for most of the trip


def test_stops_only_at_red_lights_for_five_seconds():
    pts = geo.simulate(NORTH_2KM, 36, "drive", rng=random.Random(2))
    steps = [abs(b[2] - a[2]) for a, b in zip(pts, pts[1:])]
    assert max(steps) <= 10 / 10 * 1.5 + 0.01  # never faster than the drive mode's braking
    assert not any(p[2] == 0 for p in pts[1:-1])  # no lights, no stops (no stop signs, no random pauses)

    line = [[0.0, 0.0], [0.0, 0.009], [0.0, 0.018]]  # a light 1 km in
    trips = [geo.simulate(line, 36, "drive", lights=[1], rng=random.Random(s)) for s in range(20)]
    held = [sum(1 for p in t[1:-1] if p[2] == 0) for t in trips]
    assert 3 <= sum(1 for h in held if h) <= 17  # about half the lights are red
    assert all(h in (0, 5, 6) for h in held)  # a red holds ~5 s


def test_simulate_slows_for_a_sharp_turn():
    corner = [[0.0, 0.0], [0.0, 0.005], [0.005, 0.005]]  # ~556 m north, then a 90° right
    pts = geo.simulate(corner, 36, "drive", rng=random.Random(3))
    near = [p[2] for p in pts if geo.dist(p, corner[1]) < 10 and p[2] > 0]
    assert near and min(near) < 6


def test_realistic_speed_drives_each_road_at_its_limit():
    line = [[0.0, 0.0], [0.0, 0.009], [0.0, 0.018]]
    pts = geo.simulate(line, 36, "drive", road_kmh=[30, 90], rng=random.Random(4))
    first = [p[2] * 3.6 for p in pts if 0.003 < p[1] < 0.007 and p[2] > 0]
    second = [p[2] * 3.6 for p in pts if 0.012 < p[1] < 0.016 and p[2] > 0]
    assert 25 < sum(first) / len(first) < 35 and 75 < sum(second) / len(second) < 105


def test_drift_stays_in_radius_and_wanders_smoothly():
    d, last = geo.Drift(5, random.Random(5)), None
    for _ in range(500):
        p = d([10, 50])
        assert geo.dist([10, 50], p) <= 5.01
        if last:
            assert geo.dist(last, p) < 3  # small steps, not a fresh jump each second
        last = p
    assert not math.isclose(geo.dist([10, 50], p), 0)


def test_a_route_across_the_180th_meridian_goes_the_short_way():
    from spoofnow import geo
    pts = geo.simulate([[179.9999, 0.0], [-179.9999, 0.0]], 5, rng=__import__("random").Random(1))
    assert all(abs(p[0]) > 179.99 for p in pts)  # never swings round through the rest of the world
