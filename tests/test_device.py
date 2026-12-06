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
