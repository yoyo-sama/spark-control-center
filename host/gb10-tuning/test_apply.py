#!/usr/bin/env python3
"""Auto-test de plan() : assert nus, aucun framework, pas de root ni de GPU."""
import importlib.util
import os

_here = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("gb10_apply", os.path.join(_here, "apply.py"))
apply = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(apply)

plan = apply.plan


def by_key(actions, key):
    for a in actions:
        if a["key"] == key:
            return a
    return None


def all_argv(actions):
    out = []
    for a in actions:
        out.extend(a["argv"])
    return out


# 1. etat valide complet -> argv exacts pour chaque cle, aucune cle rejetee.
state = {
    "version": 1,
    "updatedAt": "2026-09-12T09:40:00.000Z",
    "gpuClockLimitMhz": 2100,
    "gpuPersistenceMode": True,
    "swapDisabled": False,
    "vmSwappiness": 10,
    "thermalMonitor": False,
}
actions, rejected = plan(state, swap_used_bytes=0)
assert rejected == []
assert len(actions) == 5
assert by_key(actions, "gpuClockLimitMhz") == {
    "key": "gpuClockLimitMhz", "argv": ["nvidia-smi", "-lgc", "300,2100"],
    "status": "ok", "detail": "nvidia-smi -lgc 300,2100",
}
assert by_key(actions, "gpuPersistenceMode") == {
    "key": "gpuPersistenceMode", "argv": ["nvidia-smi", "-pm", "1"],
    "status": "ok", "detail": "nvidia-smi -pm 1",
}
assert by_key(actions, "swapDisabled") == {
    "key": "swapDisabled", "argv": ["swapon", "-a"],
    "status": "ok", "detail": "swapon -a",
}
assert by_key(actions, "vmSwappiness") == {
    "key": "vmSwappiness", "argv": ["sysctl", "-w", "vm.swappiness=10"],
    "status": "ok", "detail": "sysctl -w vm.swappiness=10",
}
assert by_key(actions, "thermalMonitor") == {
    "key": "thermalMonitor", "argv": ["systemctl", "stop", "gb10-thermal-monitor.service"],
    "status": "ok", "detail": "systemctl stop gb10-thermal-monitor.service",
}

# 2. valeur malicieuse (injection shell) -> aucun argv emis pour cette cle.
actions, rejected = plan({"version": 1, "gpuClockLimitMhz": "2100; rm -rf /"}, swap_used_bytes=0)
a = by_key(actions, "gpuClockLimitMhz")
assert a["status"] == "skipped"
assert a["argv"] == []
assert rejected == []
assert "rm -rf" not in " ".join(all_argv(actions))

# 3. valeurs hors bornes -> skipped, aucun argv (y compris le piege bool-est-un-int).
actions, _ = plan({"version": 1, "gpuClockLimitMhz": 9999}, swap_used_bytes=0)
a = by_key(actions, "gpuClockLimitMhz")
assert a["status"] == "skipped" and a["argv"] == []

actions, _ = plan({"version": 1, "vmSwappiness": -1}, swap_used_bytes=0)
a = by_key(actions, "vmSwappiness")
assert a["status"] == "skipped" and a["argv"] == []

actions, _ = plan({"version": 1, "vmSwappiness": True}, swap_used_bytes=0)
a = by_key(actions, "vmSwappiness")
assert a["status"] == "skipped" and a["argv"] == []

# 4. cle inconnue -> rejectedKeys, absente des actions/argv.
actions, rejected = plan({"version": 1, "evil": "x"}, swap_used_bytes=0)
assert rejected == ["evil"]
assert by_key(actions, "evil") is None
assert actions == []

# 5. swap deja trop utilise -> garde-fou, aucun swapoff.
actions, _ = plan({"version": 1, "swapDisabled": True}, swap_used_bytes=2 * 1024 ** 3)
a = by_key(actions, "swapDisabled")
assert a["status"] == "skipped"
assert a["argv"] == []
assert "swapoff" not in all_argv(actions)

# 6. reset de l'horloge GPU.
actions, _ = plan({"version": 1, "gpuClockLimitMhz": None}, swap_used_bytes=0)
a = by_key(actions, "gpuClockLimitMhz")
assert a["argv"] == ["nvidia-smi", "-rgc"]
assert a["status"] == "ok"

# 7. plafond CPU : seuls les gros coeurs (> 2808 MHz) sont touches, jamais les A725.
GB10_TOPO = {c: (3900000 if c in (5, 6, 7, 8, 9, 15, 16, 17, 18, 19) else 2808000) for c in range(20)}
actions, rejected = plan({"version": 1, "cpuBigCoreMaxMhz": 3000}, swap_used_bytes=0, cpu_topology=GB10_TOPO)
a = by_key(actions, "cpuBigCoreMaxMhz")
assert rejected == []
assert a["status"] == "ok" and a["argv"] == []
assert a["detail"] == "scaling_max_freq = 3000 MHz sur cpu5-9,15-19"
assert [os.path.basename(os.path.dirname(os.path.dirname(p))) for p, _ in a["writes"]] == \
    ["cpu5", "cpu6", "cpu7", "cpu8", "cpu9", "cpu15", "cpu16", "cpu17", "cpu18", "cpu19"]
assert all(p.endswith("/cpufreq/scaling_max_freq") and v == "3000000" for p, v in a["writes"])

# 8. plancher : sous 2808 MHz, rien n'est ecrit.
actions, _ = plan({"version": 1, "cpuBigCoreMaxMhz": 2000}, swap_used_bytes=0, cpu_topology=GB10_TOPO)
a = by_key(actions, "cpuBigCoreMaxMhz")
assert a["status"] == "skipped" and "writes" not in a

# 9. null = retour au max d'usine de chaque coeur ; valeur au-dessus du max = bornee au max.
actions, _ = plan({"version": 1, "cpuBigCoreMaxMhz": None}, swap_used_bytes=0, cpu_topology=GB10_TOPO)
a = by_key(actions, "cpuBigCoreMaxMhz")
assert {v for _, v in a["writes"]} == {"3900000"}
actions, _ = plan({"version": 1, "cpuBigCoreMaxMhz": 4500}, swap_used_bytes=0, cpu_topology=GB10_TOPO)
assert {v for _, v in by_key(actions, "cpuBigCoreMaxMhz")["writes"]} == {"3900000"}

# 10. cpufreq illisible (aucun gros coeur detecte) -> skipped, rien d'ecrit.
actions, _ = plan({"version": 1, "cpuBigCoreMaxMhz": 3000}, swap_used_bytes=0, cpu_topology={})
a = by_key(actions, "cpuBigCoreMaxMhz")
assert a["status"] == "skipped" and "writes" not in a

# 11. ecriture + relecture sur un faux sysfs.
import tempfile
d = tempfile.mkdtemp()
f = os.path.join(d, "scaling_max_freq")
open(f, "w").write("3900000")
assert apply.write_cpufreq([[f, "3000000"]]) == (True, "")
assert open(f).read() == "3000000"
ok, err = apply.write_cpufreq([[os.path.join(d, "absent", "scaling_max_freq"), "3000000"]])
assert not ok and "absent" in err

# 12. read_cpu_topology lit cpuinfo_max_freq et ignore cpufreq/cpuidle/etc.
root = tempfile.mkdtemp()
for c, k in ((0, 2808000), (5, 3900000)):
    os.makedirs(os.path.join(root, "cpu%d" % c, "cpufreq"))
    open(os.path.join(root, "cpu%d" % c, "cpufreq", "cpuinfo_max_freq"), "w").write("%d\n" % k)
os.makedirs(os.path.join(root, "cpufreq"))
os.makedirs(os.path.join(root, "cpu7"))  # cpu hors ligne : pas de cpufreq
assert apply.read_cpu_topology(root) == {0: 2808000, 5: 3900000}

# 13. vidage du cache de pages a la demande (faux /proc, faux etat).
import json
sd = tempfile.mkdtemp()
mi = os.path.join(sd, "meminfo")
open(mi, "w").write("MemTotal: 128000000 kB\nMemFree: 1000 kB\n")
dp = os.path.join(sd, "drop_caches")
req = os.path.join(sd, "drop-caches.request")
res_path = os.path.join(sd, "drop-caches.result")
assert apply.drop_caches(sd, meminfo_path=mi, drop_path=dp) is None  # aucune demande : rien
open(req, "w").write(json.dumps({"id": "abc-123", "requestedAt": "x"}))
r = apply.drop_caches(sd, meminfo_path=mi, drop_path=dp, now=1000.0)
assert r["status"] == "ok" and r["id"] == "abc-123" and r["freeBeforeBytes"] == 1024000
assert open(dp).read() == "3\n"
assert not os.path.exists(req)  # demande consommee
assert json.load(open(res_path))["id"] == "abc-123"
# deuxieme demande juste apres un vidage reussi -> skipped, rien d'ecrit
os.unlink(dp)
open(req, "w").write(json.dumps({"id": "abc-124"}))
r = apply.drop_caches(sd, meminfo_path=mi, drop_path=dp, now=1010.0)
assert r["status"] == "skipped" and not os.path.exists(dp) and not os.path.exists(req)
# id hostile -> skipped, jamais recopie, demande supprimee quand meme
open(req, "w").write(json.dumps({"id": "$(reboot)"}))
r = apply.drop_caches(sd, meminfo_path=mi, drop_path=dp, now=5000.0)
assert r["status"] == "skipped" and r["id"] is None and not os.path.exists(req)
open(req, "w").write("pas du json")
assert apply.drop_caches(sd, meminfo_path=mi, drop_path=dp, now=6000.0)["status"] == "skipped"
# dry-run : n'ecrit pas drop_caches
open(req, "w").write(json.dumps({"id": "dry"}))
r = apply.drop_caches(sd, dry_run=True, meminfo_path=mi, drop_path=dp, now=7000.0)
assert r["status"] == "ok" and r["dryRun"] and not os.path.exists(dp)
# drop_caches non inscriptible -> failed
open(req, "w").write(json.dumps({"id": "ro"}))
r = apply.drop_caches(sd, meminfo_path=mi, drop_path=os.path.join(sd, "absent", "x"), now=8000.0)
assert r["status"] == "failed"

print("OK - tous les tests passent")
