import math
import random

from spoofnow import geo

NORTH_2KM = [[0.0, 0.0], [0.0, 0.018]]


def test_simulate_starts_and_ends_on_the_route_and_averages_near_speed():
    pts = geo.simulate(NORTH_2KM, 36, "drive", rng=random.Random(1))  # 10 m/s
    assert pts[0][:2] == NORTH_2KM[0] and pts[-1][:2] == NORTH_2KM[-1]
    assert pts[0][2] == 0 and pts[-1][2] == 0
    moving = [p[2] for p in pts if p[2] > 0]
    assert 7 < sum(moving) / len(moving) < 11  # cruise ~10 m/s, minus speeding up and braking
    assert max(moving) <= 10 * 1.2 + 0.01


def test_simulate_changes_speed_gradually_and_stops_sometimes():
    pts = geo.simulate(NORTH_2KM, 36, "drive", rng=random.Random(2))
    steps = [abs(b[2] - a[2]) for a, b in zip(pts, pts[1:])]
    assert max(steps) <= 10 / 10 * 1.5 + 0.01  # never faster than the drive mode's braking
    def stops(p):
        return any(a[2] == 0 for a in p[1:-1])
    trips = [geo.simulate(NORTH_2KM, 36, "drive", rng=random.Random(s)) for s in range(20)]
    assert sum(map(stops, trips)) >= 15  # ~3 lights expected on 2 km; most trips stop at least once


def test_simulate_slows_for_a_sharp_turn():
    corner = [[0.0, 0.0], [0.0, 0.005], [0.005, 0.005]]  # ~556 m north, then a 90° right
    pts = geo.simulate(corner, 36, "drive", rng=random.Random(3))
    near = [p[2] for p in pts if geo.dist(p, corner[1]) < 10 and p[2] > 0]
    assert near and min(near) < 6


def test_road_speeds_make_fast_roads_faster():
    line = [[0.0, 0.0], [0.0, 0.009], [0.0, 0.018]]
    pts = geo.simulate(line, 36, "walk", road_kmh=[20, 60], rng=random.Random(4))
    first = [p[2] for p in pts if 0.002 < p[1] < 0.007 and p[2] > 0]
    second = [p[2] for p in pts if 0.011 < p[1] < 0.016 and p[2] > 0]
    assert sum(second) / len(second) > 1.8 * sum(first) / len(first)


def test_drift_stays_in_radius_and_wanders_smoothly():
    d, last = geo.Drift(5, random.Random(5)), None
    for _ in range(500):
        p = d([10, 50])
        assert geo.dist([10, 50], p) <= 5.01
        if last:
            assert geo.dist(last, p) < 3  # small steps, not a fresh jump each second
        last = p
    assert not math.isclose(geo.dist([10, 50], p), 0)
