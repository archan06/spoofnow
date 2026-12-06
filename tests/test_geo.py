from spoofnow import geo


def test_interpolate_spacing_and_end():
    line = [[0.0, 0.0], [0.0, 0.009], [0.0, 0.01]]  # ~1113 m north, two segments
    pts = geo.interpolate(line, 100)
    gaps = [geo.dist(a, b) for a, b in zip(pts, pts[1:])]
    assert all(abs(g - 100) < 0.5 for g in gaps[:-1]), gaps
    assert gaps[-1] <= 100.5 and pts[-1] == line[-1]
    assert len(pts) == 13


def test_jitter_stays_within_radius():
    for _ in range(200):
        assert geo.dist([10, 50], geo.jitter([10, 50], 5)) <= 5.01
