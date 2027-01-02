# Spark Control Center

[![en](https://img.shields.io/badge/lang-en-blue)](README.md) [![fr](https://img.shields.io/badge/lang-fr-red)](README.fr.md)

Spark Control Center is a web control portal for a DGX Spark workstation (GB10 chip): tune the machine, configure the AI apps running on it, and manage its Docker containers, all from the browser.

![Docker](https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white) ![React](https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=black) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Features

The sidebar has four sections, five on a clustered machine:

- **GB10** — the home view, labelled dynamically with the detected machine name. GPU and thermal tuning:
  - **Platform health** (read-only): OS and DGX build, kernel, NVIDIA driver (and whether the loaded module matches it), CUDA, container GPU access (nvidia runtime or CDI), Xid errors of the last 7 days, DKMS modules, reboot required, failed services, half-installed packages; also raised in Insights
  - **Firmware** (read-only): firmware versions known to fwupd with pending updates, ConnectX adapters (model, firmware, PSID, ports) read from sysfs, and the installed versions of the key platform packages (kernel, NVIDIA driver, CUDA, Docker, toolkit, DGX packages)
  - **History**: one telemetry sample a minute kept 7 days (CPU, memory, GPU utilization / power / temperature, hottest thermal zone, network, disk I/O), 1 h / 6 h / 24 h / 7 d windows with backward navigation, average and peak per window
  - **Activity log**: every change made through the console (GB10 settings, cache drops, container actions, deploys, config / port / skill edits) with its outcome, time and client; only allow-listed details are kept (desired values, deploy repo without credentials, backup paths), never tokens or file contents
  - **Thermal & fans** (read-only): RPM of both ACPI fans, the ACPI thermal zones (SoC, GPU, CPU clusters, uncore) and the BIOS / Embedded Controller versions — exposed since BIOS 5.0; the fans stay driven by the EC
  - **Storage** (read-only): model, technology (NVMe SSD / SSD / HDD) and interface (PCIe generation and lanes), capacity, temperature of each disk, plus mount point, filesystem and free space per partition, and NVMe **SMART health** (wear, spare, media errors, power-on hours, unsafe shutdowns, data read/written) through a host timer
  - **Unified memory**: one bar splitting the shared CPU/GPU memory into each CUDA process (with its container), other use, reclaimable page cache and free memory, the largest processes, and a **Drop page cache** button applied by the host
  - **Disk space**: what fills the root filesystem (Docker, Hugging Face / Ollama / ComfyUI / LM Studio model folders, home directories without models, rest of the system), measured hourly by the host with `du` at low priority
  - **Safe reboot**: a **Reboot** button with confirmation; the host waits for the GPU to be idle and cool (at most 5 minutes, cancellable while waiting), then reboots
  - **Settings**: GPU clock cap (with **Balanced 2200** / **Efficient 1800 MHz** presets), CPU clock cap (X925 cores), persistence mode, swap, `vm.swappiness`, thermal monitor
  - **A switch never lies**: every desired setting is compared against what the machine actually reports, with an explicit per-setting state (`ok`, `pending`, `failed`, `skipped`, `diverged`, `unverified`, `unset`) — some GB10 firmwares silently ignore `nvidia-smi -lgc`, and a UI that just echoed the request back would be lying
  - **Only what you set**: settings the user never touched are not persisted
  - **Unprivileged container**: it only writes a desired-state JSON that a root systemd oneshot validates against a strict allow-list and applies (details under "GB10 tuning" below)
- **Apps** — reads and surgically edits the configuration of the AI tools installed on the host:
  - **ComfyUI**: the command-line flags in its `compose.yaml`, and its user scripts
  - **opencode** (`opencode.json`): default model, `limit.context`, compaction, skill paths/urls
  - **Claude Code**: settings files, plugins, MCP servers, hooks — read-only except a short whitelist of harmless keys
  - **Edit pipeline**: preview → line diff → warnings → explicit confirmation → atomic write preserving the file's owner and mode, with a timestamped `.bak` and a content-hash check that refuses a preview if the file changed meanwhile. Secrets are masked
  - **Shared skills manager**: the same skills are loaded by both opencode and Claude Code, so duplicates across roots are flagged
  - **Insight engine**: flags the real problems of this machine (rules live in `backend/rules.js`) rather than listing a catalogue
- **Containers**
  - **Container list**: status, image, restart policy, **launch directory** (host bind mounts + WorkingDir) and a **direct link to the app** for every published TCP port
  - **Host-network port auto-detection**: apps running with `network_mode: host` (no published ports) get their listening ports detected through `/proc` (socket inodes ↔ TCP tables matching)
  - **Container detail**: CPU/RAM stats (CPU memory + GPU VRAM), network, history charts, configuration (command, ports, mounts)
  - **Interactive terminal**: in-browser shell (xterm.js + WebSocket) in any running container, with automatic bash/sh detection and resizing
  - **GitHub deploy**: clone → build → run a repository straight from the UI, with live logs (SSE), timeout and automatic cleanup
  - **Actions**: start / stop / restart / delete with confirmation
- **Cluster** (shown when a ConnectX cable is connected or the app is paired) — both GB10s side by side: GPU, memory, CPU, inference engines and health alerts of each machine; the **ConnectX link** (addresses, negotiated speed, MTU, RDMA and TCP/IP traffic); **models split** across the machines (vLLM, SGLang, Ray, llama.cpp RPC, torchrun); **consistency** (DGX OS, kernel, driver, ConnectX firmware, MTU, caps), also reported in the Insights; **Reboot** and **Shut down** buttons on each machine, with a confirmation
- **DGX Dashboard** — the machine's own NVIDIA dashboard, embedded

Outside that navigation:

- **System dashboard**: CPU, memory, disk, NVIDIA GPUs (via `nvidia-smi`), container/image/volume counters, real-time gradient charts
- **System updates**: read from apt — counts and the per-package list, read-only (installing stays on the host)
- **Automatic machine identity detection**: vendor, model, BIOS, serials, DGX platform, chip, OS, network interfaces — what makes the app portable to another DGX Spark whatever its brand — the home directory is auto-detected, the `SPARK_HOME` variable is only an override
- **Dark / light theme**: modern monochrome interface (Inter font, Lucide icons, JetBrains Mono for technical data), persisted toggle defaulting to system preference

## Stack

| Component | Technologies |
|---|---|
| Frontend | React 19, Vite, TypeScript, TailwindCSS v4, xterm.js, Recharts, Lucide |
| Backend | Node.js, Express 5, dockerode, ws (WebSocket), SSE |
| Packaging | Single multi-stage Docker image (frontend build + backend + gzip compression) |

## Installation

### Prerequisites

- [Docker Engine](https://docs.docker.com/get-docker/) ≥ 20.10 with [Compose v2](https://docs.docker.com/compose/) (`docker compose`)
- The Docker socket `/var/run/docker.sock` must be accessible to the user running compose (the backend mounts it as a bind mount)
- *(Optional)* NVIDIA drivers + [nvidia-container-toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) for GPU metrics

### Install and start

```bash
# 1. Clone the repository
git clone https://github.com/yoyo-sama/spark-control-center.git
cd spark-control-center

# 2. Build and start (no environment variables required)
docker compose up -d --build
```

`~/.claude.json` must exist before the first start. If Claude Code has never run on the machine, `docker compose up` stops on `bind source path does not exist`: run `touch ~/.claude.json`, then try again.

The application is available at **http://localhost:8081**.

Everything runs in a **single container**: the Node backend serves both the API (including the WebSocket terminal) and the static frontend.

### Without an NVIDIA GPU

The `docker-compose.yml` reserves GPUs through `deploy.resources` (nvidia runtime). Without a GPU — or without nvidia-container-toolkit — remove this block:

```yaml
    deploy:
      resources:
        reservations:
          devices:
            - driver: nvidia
              count: all
              capabilities: [gpu]
```

Everything else works normally; the GPUs section simply stays empty.

### Update

Containers never update themselves: they keep running the image they were started from. To update an existing installation:

```bash
cd spark-control-center

# 1. Fetch the latest code
git pull

# 2. Rebuild the image and restart the container
docker compose up -d --build
```

`docker compose up -d --build` takes care of everything: it rebuilds the single image from the new sources (frontend + backend), stops the outdated container and starts a new one, reusing the settings from `docker-compose.yml` (Docker socket, `pid: host`, GPU reservation, port mapping).

The update is safe for your environment:
- the only state the application writes is the **telemetry history** (one JSON Lines file per day, 7 days) and the **activity log** (`audit.jsonl`, rotated at 1 MB, one older file kept) in the `scc-data` named volume: it survives `docker compose up -d --build`; `docker volume rm spark-control-center_scc-data` (app stopped) erases it. No database, nothing else to back up
- the containers it manages are **not affected** — they keep running during the update
- your theme preference is stored in the browser and survives updates

Verify the update:

```bash
docker compose ps        # the app container should be "Up"
git log --oneline -1     # installed version
```

To roll back to a previous version:

```bash
git checkout <commit-hash>
docker compose up -d --build
```

### Stop

```bash
docker compose down
```

### Configuration

No configuration is required. Optional variables (through the `environment:` section of the `app` service in compose):

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Internal server port (serves both the API and the frontend) |

> To expose the UI on a port other than 8081, edit the `ports:` section of the `app` service (e.g. `"9090:3001"`).

## GB10 tuning

### The principle

The container stays **unprivileged**: the app writes `/etc/gb10-tuning/state.json`, the `gb10-tuning.path` systemd unit detects the change and triggers `gb10-tuning.service` (a oneshot, running as root) which applies the settings and writes `result.json`, read back by the app to display the actual state.

### Security warning

The app has **no authentication** (an assumed choice for v1) and this JSON drives root-level commands — hence the bind on `127.0.0.1` and the strict allow-list validation in `apply.py`.

### Install

```bash
sudo install -d -m 755 /etc/gb10-tuning
sudo install -m 755 host/gb10-tuning/apply.py /usr/local/sbin/gb10-apply.py
sudo install -m 644 host/gb10-tuning/gb10-tuning.path \
                    host/gb10-tuning/gb10-tuning.service \
                    host/gb10-tuning/gb10-thermal-monitor.service \
                    host/gb10-tuning/gb10-drop-caches.path \
                    host/gb10-tuning/gb10-drop-caches.service \
                    host/gb10-tuning/gb10-reboot.path \
                    host/gb10-tuning/gb10-reboot.service \
                    host/gb10-tuning/gb10-poweroff.path \
                    host/gb10-tuning/gb10-poweroff.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now gb10-tuning.path gb10-tuning.service gb10-drop-caches.path gb10-reboot.path gb10-poweroff.path
```

**Drop page cache.** Not a desired state (nothing to replay at boot), so it has its own path: the app drops `/etc/gb10-tuning/drop-caches.request` (a random id, nothing else), `gb10-drop-caches.path` runs `gb10-apply.py --drop-caches`, which deletes the request, runs `sync` then writes `3` to `/proc/sys/vm/drop_caches` and records the memory freed in `drop-caches.result`. At most one drop every 30 seconds. Useful on the GB10 because CUDA does not always reclaim the page cache, so a large model can fail to load while `MemAvailable` looks fine.

**Safe reboot.** Same pattern: the app drops `/etc/gb10-tuning/reboot.request` (a random id), `gb10-reboot.path` runs `gb10-apply.py --reboot`, which deletes the request, then polls `nvidia-smi` every 5 seconds and waits for 3 samples in a row at or below 10 % GPU utilization and 60 °C (at most 5 minutes: past that it reboots anyway), before `sync` and `systemctl reboot`. Progress is written to `reboot.result`; `reboot.cancel`, dropped by the **Cancel** button, stops the wait. Safeguard: nothing happens if the machine booted less than 5 minutes ago. The API requires `{"confirm": "reboot"}` in the body. **Since the app has no authentication, anyone who can open it can reboot the machine** (accepted choice). Idea taken from [MyDGX](https://github.com/yadox666/MyDGX)'s `gb10-safe-reboot.sh` (MIT license), reimplemented.

**Shutdown.** Same steps (GPU wait, can be cancelled) with its own files and unit: `poweroff.request`, `gb10-poweroff.path`, `gb10-apply.py --poweroff`, `systemctl poweroff`. It is requested from the Cluster page. To start the machine again, someone has to press its power button.

`gb10-thermal-monitor.service` points at `thermal-monitor.sh` through an absolute path: systemd does not expand `$HOME`, so adjust that `ExecStart=` line to this machine before installing the unit.

### Uninstall

```bash
sudo systemctl disable --now gb10-tuning.path gb10-tuning.service gb10-drop-caches.path gb10-reboot.path gb10-poweroff.path
sudo nvidia-smi -rgc
for f in /sys/devices/system/cpu/cpu*/cpufreq; do cat $f/cpuinfo_max_freq | sudo tee $f/scaling_max_freq >/dev/null; done
```

`nvidia-smi -rgc` resets the GPU to its factory clocks, the loop does the same for the CPU cores.

### v1 settings and measured effects

| Setting | Measured effect |
|---|---|
| Root cause of the crashes | A power spike from 14 W to 85 W triggers the over-current protection — **not** a thermal throttle |
| Clock cap at 2100 MHz | ComfyUI video generation (GPU saturated): 85 W under load brought down to ~50 W, 72–79 °C (barely changed), no more crashes ([NVIDIA forum](https://forums.developer.nvidia.com/t/unlocking-the-power-of-the-spark-in-comfyui-no-crashes/360336)) |
| Clock cap at 2200 MHz (variant) | vLLM LLM serving, 8-min **average** (decode is memory-bound, the GPU often waits): 63 W → 40 W, peak 90 → 78 °C, no more thermal throttling, at a cost of 1% in decoding and 3.9% in prefill ([agjs/gb10-clock-cap](https://github.com/agjs/gb10-clock-cap)). Not comparable with the 2100 MHz row: different workload and metric |
| CPU cap at 3000 MHz on the X925 cores | Adds to the GPU cap. While the GPU computes, vLLM leaves 2–3 big cores busy-waiting at 3.9 GHz and CPU and GPU share one budget: with the GPU already at 1800 MHz, capping the X925 cores (`cpu5-9`, `cpu15-19`) via cpufreq `scaling_max_freq` saved another 10–15 W and brought the peak from 84–90 °C to ~70 °C, with no performance loss ([NVIDIA forum](https://forums.developer.nvidia.com/t/lets-optimize-dgx-spark/387929)). Never below 2808 MHz (the A725 cores' max); big cores are detected from `cpuinfo_max_freq`, so the A725 are never touched. `gb10-tuning.service` runs `After=nv-cpu-governor.service`, which rewrites frequencies at boot, and the app reads `scaling_max_freq` back to flag a cap that was rewritten |
| Power limit | `nvidia-smi -q -d POWER` returns `Power Limit: N/A` on this GPU — the clock cap is the **only** lever, no wattage limit is adjustable |
| `CUDA_CACHE_MAXSIZE=4294967296` | 20 s/step → 6.6 s/step (×3) |

### Swap warning

`swapoff` under memory pressure can trigger an OOM kill — hence the guard rail (refuses if more than 512 MiB of swap are currently in use).

### Honesty caveat

Some GB10 units ignore `nvidia-smi -lgc` depending on their firmware — the UI therefore compares the desired state to the actual state and flags any divergence.

### Environment variables

- Recommended: `CUDA_CACHE_MAXSIZE=4294967296`, `NCCL_P2P_DISABLE=1`
- To avoid: `CUDA_CACHE_DISABLE=1`, `PYTORCH_NO_CUDA_MEMORY_CACHING=1` (memory fragmentation and OOM)

### `GB10_STATE_DIR`

This environment variable overrides the state directory (both for the backend and the script), which allows testing without touching `/etc`.

## System updates

### The principle

The DGX Dashboard's `/api/v1/updates/*` endpoints require its own auth and only listen on `127.0.0.1`, unreachable from this container — so the console reads the real source instead: apt, via the files the host already maintains.

The flow is **one-way, host → app**: `dgx-updates.timer` runs hourly on the host and writes `/var/lib/spark-control-center/updates.json`, which this app only reads. Unlike the `gb10-tuning` pipeline, nothing the app writes ever triggers a host command, so no allow-list is needed here.

- Update counts (`85 updates`, `14 security`) come from `updates.json`, where `dgx-updates.sh` stores the machine-readable output of `/usr/lib/update-notifier/apt-check` (the same numbers update-notifier shows). Without the timer they fall back to `/var/lib/update-notifier/updates-available`, refreshed by the system's own `apt-daily.timer`; that file follows the system locale and only its English sentences are parsed.
- The script runs `apt` with `LC_ALL=C`: under a French locale `apt list` prints `[pouvant être mis à jour depuis : …]` and the package list came out empty.
- The per-package list (name/current/candidate) comes from `updates.json`, refreshed by `dgx-updates.timer` below.
- Installing updates still happens via the DGX Dashboard or `apt` on the host — not from this console.

### Install

```bash
sudo install -m 755 host/dgx-updates/dgx-updates.sh /usr/local/sbin/dgx-updates.sh
sudo install -m 644 host/dgx-updates/dgx-updates.service \
                    host/dgx-updates/dgx-updates.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dgx-updates.timer
```

### Uninstall

```bash
sudo systemctl disable --now dgx-updates.timer
sudo rm /usr/local/sbin/dgx-updates.sh /etc/systemd/system/dgx-updates.service /etc/systemd/system/dgx-updates.timer
```

### Environment variables

- `UPDATES_OUT` (script): overrides the JSON output path, for testing without touching `/var/lib`.
- `UPDATE_NOTIFIER_FILE`, `APT_STAMP_FILE`, `UPDATES_JSON` (backend): override the three input paths, for testing.

Without the timer installed, `/api/updates` still returns 200 with `pipelineInstalled: false` and a `note` explaining the package list is absent — the summary counts (which don't depend on the timer) are unaffected.

## Platform health

Driver, CUDA, kernel and Docker runtimes are read by the app itself. The rest needs root or host paths, so it follows the same **one-way, host → app** flow: `dgx-health.timer` runs `dgx-health.py` at boot and every 15 minutes, which reads `journalctl -k` (NVIDIA Xid errors of the last 7 days), `dkms status`, `/var/run/reboot-required`, `systemctl list-units --state=failed`, `dpkg --audit`, `nvidia-ctk --version`, `/usr/local/cuda/version.json`, `fwupdmgr get-devices` / `get-updates` (cached metadata only, never refreshed) and `dpkg-query` for the key packages, then writes `/var/lib/spark-control-center/health.json`. Every command only reads.

Once an hour, the same script also measures with `du -sx` what takes the root filesystem: `/var/lib/docker`, the known model folders (`~/.cache/huggingface`, `~/.ollama`, `~/comfyui-spark/models`, `~/.cache/torch`, `~/.lmstudio/models`, `/usr/share/ollama/.ollama`, `/var/lib/ollama`) and each `/home/<user>` without its models; the rest of the used space is "system and everything else". The service runs with `Nice=19` and `IOSchedulingClass=idle` so it does not slow down a running inference.

- **Critical**: `nvidia-smi` fails (e.g. driver/library version mismatch), or a hardware/firmware Xid (48, 63, 64, 74, 79, 92, 94, 95, 119, 120). **Warning**: loaded nvidia module older than the driver packages (reboot), no GPU access for containers (neither `nvidia` runtime nor CDI), application Xid (13, 31, 43…), DKMS module not installed, reboot required, failed services, half-installed packages.
- Without the timer, those lines show as unknown; the rest still works.

Idea taken from [MyDGX](https://github.com/yadox666/MyDGX) (MIT license), reimplemented.

### Install

```bash
sudo install -m 755 host/dgx-health/dgx-health.py /usr/local/sbin/dgx-health.py
sudo install -m 644 host/dgx-health/dgx-health.service \
                    host/dgx-health/dgx-health.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now dgx-health.timer
```

### Uninstall

```bash
sudo systemctl disable --now dgx-health.timer
sudo rm /usr/local/sbin/dgx-health.py /etc/systemd/system/dgx-health.service /etc/systemd/system/dgx-health.timer
```

## Storage health

An NVMe drive's SMART log needs root (admin ioctl on `/dev/nvmeN`). Same principle as system updates, **one-way, host → app**: `nvme-smart.timer` runs `nvme-smart.py` at boot and every 15 minutes; it reads `nvme smart-log -o json` (or `smartctl -a` as a fallback) and writes `/var/lib/spark-control-center/nvme-smart.json`, already mounted read-only into the container. The app triggers nothing.

- **Critical**: the drive's critical warning bits are set, or spare is below the vendor threshold. **Warning**: media errors, 80 % of rated endurance used, or time spent above the critical temperature. An insight is raised as well.
- A snapshot older than one hour is flagged stale (timer stopped).
- "Unsafe shutdowns" counts every power loss without a clean shutdown, freezes and forced resets included.
- Needs `nvme-cli` (`sudo apt install nvme-cli` if missing) or `smartmontools`.

Idea taken from [MyDGX](https://github.com/yadox666/MyDGX) (MIT license), reimplemented.

### Install

```bash
sudo install -m 755 host/nvme-smart/nvme-smart.py /usr/local/sbin/nvme-smart.py
sudo install -m 644 host/nvme-smart/nvme-smart.service \
                    host/nvme-smart/nvme-smart.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now nvme-smart.timer
```

### Uninstall

```bash
sudo systemctl disable --now nvme-smart.timer
sudo rm /usr/local/sbin/nvme-smart.py /etc/systemd/system/nvme-smart.service /etc/systemd/system/nvme-smart.timer
```

## Cluster

### The principle

Two GB10s connected through their ConnectX port (NVIDIA's [Connect Two Sparks](https://build.nvidia.com/spark/connect-two-sparks) guide). Each machine keeps its own app on `127.0.0.1`. A second container, the **relay** (`peer`), is the only part the other machine can reach: it listens on the cable's address only, requires a shared token and accepts two requests only: reading the machine's status, and asking it for a reboot, a shutdown or their cancellation. It has no `docker.sock`, no mount and no privilege. Those two buttons are the only thing one machine can do to the other; they need the `gb10-reboot` and `gb10-poweroff` units on the target machine (“GB10 tuning”). **Anyone who can open either app can therefore shut down both machines.**

The token travels over plain HTTP: use it on the direct cable between the two machines, not on a shared network.

### Install

Read each machine's ConnectX address (`ip -br addr`, `enp1s0f…` interfaces), create one token (`openssl rand -hex 32`), then on **each** machine add to the `.env` file next to `docker-compose.yml`:

```bash
COMPOSE_PROFILES=cluster
CLUSTER_BIND=10.100.0.2      # address of THIS machine
CLUSTER_PEERS=10.100.0.1     # address of the OTHER machine
CLUSTER_TOKEN=…              # the same token on both sides
```

```bash
chmod 600 .env
docker compose up -d --build
```

The two addresses are swapped on the second machine. The relay listens on port 8082; `docker compose logs peer` tells whether it is still waiting for the cable's address.

### Uninstall

`docker compose rm -sf peer`, remove these lines from `.env`, then `docker compose up -d`.

## Structure

```
├── backend/
│   ├── index.js        # REST API, WebSocket exec, GitHub deploy, static serving
│   ├── cluster.js      # Cluster view (this machine + its peer), with clusterlink.js and workloads.js
│   ├── peer.js         # Cluster relay (separate container, the only part the peer can reach)
│   ├── firmware.js     # Firmware (fwupd, ConnectX) and installed versions
│   ├── history.js      # Telemetry history (1-min sampler, JSONL per day, 7 days)
│   ├── audit.js        # Activity log (middleware on every changing request)
│   ├── health.js       # Platform health checks
│   ├── memory.js       # Unified memory view + page cache drop request
│   ├── gb10.js         # GB10 desired/actual state
│   ├── apps.js         # App registry + the edit pipeline
│   ├── skills.js       # Shared skills manager
│   ├── insights.js     # Insight engine
│   ├── rules.js        # Insight rule catalogue
│   ├── machine.js      # Machine identity
│   ├── updates.js      # System updates
│   ├── hostports.js    # Listening port detection (host-network containers)
│   ├── metrics.js      # System / GPU / container stats metrics
│   ├── *.test.js       # Test suites (node --test)
│   └── fixtures/       # Test fixtures
├── frontend/
│   ├── src/
│   │   ├── components/ # Dashboard, ContainerDetail, Terminal, DeployModal…
│   │   ├── lib/        # dark/light theme hook
│   │   ├── types.ts
│   │   └── App.tsx
│   └── vite.config.ts  # /api proxy for local development
├── host/
│   ├── gb10-tuning/    # apply.py + its test, systemd .path/.service units
│   ├── dgx-health/     # Platform health snapshot (+ its test), systemd service and timer
│   ├── dgx-updates/    # Snapshot script, systemd service and timer
│   └── nvme-smart/     # NVMe SMART snapshot (+ its test), systemd service and timer
├── Dockerfile          # Single multi-stage image (frontend build + backend)
└── docker-compose.yml
```

## API

| Method | Route | Description |
|---|---|---|
| GET | `/api/containers` | Container list (+ detected ports, directories) |
| GET | `/api/containers/:id` | Container detail |
| GET | `/api/containers/:id/stats` | Live stats (CPU/RAM/network/VRAM) |
| POST | `/api/containers/:id/start\|stop\|restart` | Lifecycle actions |
| DELETE | `/api/containers/:id` | Remove container |
| GET | `/api/system` | System + GPU metrics |
| POST | `/api/deploy/github` | GitHub repository deploy |
| GET | `/api/events/deploy/:id` | Deploy logs (SSE) |
| GET | `/api/gb10/state` | GB10 desired + actual state |
| PUT | `/api/gb10/state` | Update the desired GB10 state |
| POST | `/api/gb10/reapply` | Re-trigger the host-side apply |
| GET | `/api/gb10/thermal` | Fans (RPM, ACPI level), thermal zones, BIOS / EC versions (read-only) |
| GET | `/api/gb10/memory` | Unified memory: CUDA processes, other use, reclaimable cache, free, largest processes, last page cache drop |
| POST | `/api/gb10/memory/drop-caches` | Ask the host to drop the page cache (202, 409 if one is pending) |
| GET | `/api/gb10/reboot` | Safe reboot status (request pending, waiting for the GPU, last result) |
| POST | `/api/gb10/reboot` | Request a safe reboot; body `{"confirm": "reboot"}` required (202, 400 without it, 409 if already in progress) |
| POST | `/api/gb10/reboot/cancel` | Cancel a pending reboot (409 if there is none) |
| GET | `/api/gb10/storage` | Disks (model, technology, interface, capacity, temperature) and partitions (mount point, filesystem, free space), NVMe SMART health, root filesystem space breakdown, read-only |
| GET | `/api/apps` | App registry summary |
| GET | `/api/apps/:id` | App detail (detection, facts) |
| POST | `/api/apps/:id/preview` | Preview an app config edit (diff + warnings) |
| POST | `/api/apps/:id/apply` | Apply a previewed edit |
| GET | `/api/skills` | Skills list across roots |
| GET | `/api/skills/:name` | Skill detail |
| POST | `/api/skills/preview` | Preview a skill toggle/import |
| POST | `/api/skills/apply` | Apply a previewed skill change |
| GET | `/api/insights` | Insight engine findings |
| GET | `/api/health` | Platform health checks (driver, CUDA, Xid, DKMS, reboot, services, packages) |
| GET | `/api/firmware` | Firmware (fwupd devices and pending updates, ConnectX adapters) and installed versions of key packages |
| GET | `/api/history?range=1h\|6h\|24h\|7d&end=<ms>` | Telemetry history of the window, downsampled to at most 360 points (average and max each) |
| GET | `/api/audit?limit=200` | Activity log, newest first |
| GET | `/api/cluster` | Both machines, the link, split models and differences |
| GET | `/api/cluster/node` | This machine's own status (what the relay passes on) |
| POST | `/api/cluster/power` | Reboots or shuts down a cluster machine; body `{"address", "action", "confirm"}`, `action` = `reboot`, `poweroff` or `cancel`, repeated in `confirm` |
| POST | `/api/cluster/node/power` | The same request for this machine only (called by the relay) |
| GET | `/api/machine` | Machine identity |
| GET | `/api/updates` | System updates (apt) |
| WS | `/api/exec/:id` | Interactive terminal |

## Development

Local development environment (outside Docker):

```bash
# Backend (port 3001)
cd backend && npm install && npm start

# Frontend (port 5173, /api proxy → localhost:3001)
cd frontend && npm install && npm run dev
```

Tests need no setup, the fixtures are in the repo:

```bash
cd backend && node --test              # backend suite
python3 host/gb10-tuning/test_apply.py # root-side apply script
```

## Security note

The application has **no authentication** and the terminal grants a shell inside containers. The app binds to `127.0.0.1` only (the optional cluster relay exposes, behind a token, only the machine's status, reboot and shutdown), cross-origin requests are refused (no CORS header is sent), and WebSocket upgrades whose `Origin` does not match the server's own host are rejected — a browser applies no CORS to WebSockets, so any page the user visited could otherwise have opened a shell in a container. None of this is authentication: intended for a local network or trusted environment; put it behind an authenticating proxy if it must leave the machine.
