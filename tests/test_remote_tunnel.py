import asyncio

from spoofnow import remote_tunnel as rt


class Core:
    def __init__(self):
        self.tunnel_tasks, self.started = {}, []

    def tunnel_exists_for_udid(self, udid):
        return False

    async def start_tunnel_task(self, task_id, service, protocol=None):
        self.started.append(("remotepairing", task_id, protocol))

    async def start_mobdev2_tunnel_task(self, task_id, client, service):
        self.started.append(("lockdown", task_id, None))


def test_dial_prefers_remote_pairing_over_tcp(monkeypatch):
    async def ok(udid, ip, port, autopair, connect_timeout):
        assert (udid, ip, port, autopair) == ("U", "100.1.2.3", 49152, False)
        return object()
    monkeypatch.setattr(rt, "create_core_device_tunnel_service_using_remotepairing", ok)

    async def go():
        core = Core()
        await rt._dial(core, "100.1.2.3", "U")
        await asyncio.sleep(0)
        return core
    core = asyncio.run(go())
    assert core.started == [("remotepairing", "spoofnow-100.1.2.3", rt.TunnelProtocol.TCP)]


def test_dial_falls_back_to_lockdown(monkeypatch):
    async def refused(*a, **k):
        raise ConnectionRefusedError()

    async def records(udid, _):
        return [{"k": 1}]

    async def tcp(ip, pair_record, autopair):
        return object()

    class Proxy:
        @staticmethod
        async def create(client):
            return object()
    monkeypatch.setattr(rt, "create_core_device_tunnel_service_using_remotepairing", refused)
    monkeypatch.setattr(rt.lockdown_mod, "_known_lockdown_pair_records", records)
    monkeypatch.setattr(rt.lockdown_mod, "create_using_tcp", tcp)
    monkeypatch.setattr(rt, "CoreDeviceTunnelProxy", Proxy)

    async def go():
        core = Core()
        await rt._dial(core, "10.0.0.5", "U")
        await asyncio.sleep(0)
        return core
    assert asyncio.run(go()).started == [("lockdown", "spoofnow-10.0.0.5", None)]
