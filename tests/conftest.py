import pytest

from spoofnow import server
from spoofnow.device import FakePhone


@pytest.fixture(autouse=True)
def no_real_phones(tmp_path, monkeypatch):
    """Tests never touch real phones on the network or the root helper's address file (it made tests flaky
    when a real phone was picked up mid-test)."""
    monkeypatch.setattr(server, "PhoneClass", FakePhone)
    monkeypatch.setattr(server, "ADDRESSES_FILE", tmp_path / "addresses.json")
    monkeypatch.setattr(server, "AWAKE_FILE", tmp_path / "keep_awake")
