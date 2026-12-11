from pymobiledevice3 import exceptions as x

from spoofnow.device import DeviceError, explain


def test_explain_maps_known_failures():
    assert explain(x.PasscodeRequiredError("m", "id", "17.0")).code == "locked"
    assert explain(x.UserDeniedPairingError()).code == "pairing_denied"  # before its PairingError parent
    assert explain(x.DeveloperModeIsNotEnabledError()).code == "developer_mode_off"
    assert explain(BrokenPipeError()).code == "connection_lost"
    assert explain(ValueError("boom")).code == "unknown"
    e = DeviceError("x", "y")
    assert explain(e) is e

if __name__ == "__main__":
    test_explain_maps_known_failures(); print("ok")


def test_outdated_helpers_finds_only_old_builds(monkeypatch):
    import subprocess as sp

    from spoofnow import device
    ps = "\n".join([
        "  101 /A/SpoofNow.app/Contents/MacOS/SpoofNow tunneld /log",  # Dec 5 build: no marker
        f"  102 /A/SpoofNow.app/Contents/MacOS/SpoofNow tunneld /log /addr 55 /awake {device.HELPER_VERSION}",
        "  103 osascript -e do shell script \"/A/SpoofNow tunneld /log\" with administrator privileges",
        "  104 /usr/bin/python3 -m spoofnow tunneld /log /addr 55 /awake helper-v1",  # dev run, older marker
        "  105 /usr/sbin/somethingelse tunneld",
        "  106 /Applications/SpoofNow.app/Contents/MacOS/SpoofNow tunneld-service /log /addr @/pid /awake helper-v1",  # boot service
        "  107 /bin/zsh -c grep 'MacOS/SpoofNow tunneld ' notes.txt",  # merely mentions it: never killed
    ])
    monkeypatch.setattr(device.subprocess, "run", lambda *a, **k: sp.CompletedProcess(a, 0, stdout=ps))
    assert device.outdated_helpers() == [101, 104]


def test_close_gives_up_on_a_dead_link(monkeypatch):
    import asyncio, time
    from spoofnow import device
    monkeypatch.setattr(device, "CLOSE_TIMEOUT", 0.2)
    p = device.Phone()

    async def hang():
        await asyncio.sleep(60)
    p._close_all = hang
    t = time.monotonic()
    asyncio.run(p.close())
    assert time.monotonic() - t < 1 and p.rsd is None
