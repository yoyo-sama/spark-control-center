# Handover — Spark Control Center

> Document de passation : tout ce qu'un autre assistant (ou un humain) doit savoir pour reprendre le projet
> à froid. **À tenir à jour à chaque changement notable** (voir `CLAUDE.md`).
> Dernière mise à jour : 2027-01-01, sur `main` = `eeca82a` (merge de la PR #16, cluster) ;
> branche `claude/project-thread-nyr932` = boutons « Redémarrer » et « Éteindre » de la page Cluster.

## 1. En une phrase

Portail web de contrôle pour une station **DGX Spark (puce GB10)** : réglage de la machine (plafonds
GPU/CPU, swap, thermique), configuration des apps IA installées sur l'hôte (ComfyUI, opencode, Claude Code,
skills partagés), gestion des conteneurs Docker, mises à jour système, le tout depuis le navigateur.

- Dépôt : `yoyo-sama/spark-control-center` (propriétaire : Lionel, GitHub `yoyo-sama`).
- Lectures de référence : `README.fr.md` (fonctionnalités, installation, API) et
  `TOUR-DE-CONTROLE-CHANGELOG.md` (journal détaillé des chantiers, raisons des choix, tests en attente).

## 2. Conventions de travail

- **Lionel écrit en français : répondre en français.** Messages de commit en français, à l'indicatif,
  décrivant l'effet (« Ajoute… », « Corrige… », « Rend… »). Commentaires en anglais dans `backend/`,
  `frontend/` et `host/`, en français dans `docker-compose.yml` et `.env.example`.
- Le changelog `TOUR-DE-CONTROLE-CHANGELOG.md` reçoit une entrée datée pour chaque chantier notable
  (origine, choix, ce qui a été vérifié, ce qui reste à faire). Les tests réels non joués sont marqués
  `⏳ TEST EN ATTENTE`.
- Deux READMEs à garder synchrones : `README.md` (EN) et `README.fr.md`.
- **`sudo` sur le GB10 demande le mot de passe de Lionel** : l'assistant ne l'exécute pas, il donne la
  commande exacte et Lionel la lance. `docker` marche sans `sudo`.
- Principe d'affichage constant : **un interrupteur ne ment jamais**. L'état réel de la machine est relu et
  comparé au désiré ; jamais d'état « actif » sur la seule foi d'une écriture.
- Une modification de fichier de config passe toujours par le pipeline aperçu → diff → avertissements →
  confirmation → écriture atomique + `.bak` horodaté + vérification de hash. Ce qui ne peut pas être édité
  sûrement est **refusé** avec la correction à faire, jamais deviné.

## 3. Architecture

Un **conteneur unique** (service compose `app`, conteneur `spark-control-center-app-1`) : backend
Node/Express qui sert l'API, le WebSocket du terminal et le frontend statique buildé.

| Couche | Techno |
|---|---|
| Frontend | React 19, Vite, TypeScript, Tailwind v4, xterm.js, Recharts, Lucide |
| Backend | Node.js, Express 5, dockerode, ws, SSE |
| Image | `Dockerfile` multi-stage, base **`node:20-slim`** (aucun usage de `node:sqlite` : l'historique est en JSONL, choix de Lionel du 2026-12-11) |
| État | Seuls états écrits, dans le volume nommé `scc-data` : historique de télémétrie (`/data/history/telemetry-AAAA-MM-JJ.jsonl`, 1 échantillon/min, 7 jours) et journal d'activité (`/data/audit/audit.jsonl`, rotation à 1 Mo) |
| Hôte | scripts + unités systemd sous `host/`, installés à la main par Lionel |

Points clés de `docker-compose.yml` : bind **`127.0.0.1:8081:3001`** (pas d'authentification, choix assumé),
`pid: host`, `/var/run/docker.sock`, `/sys` en lecture seule sur `/host/sys`, `/etc/gb10-tuning` en
lecture-écriture, répertoires des outils sous `${SPARK_HOME:-$HOME}` montés au même chemin des deux côtés,
réservation GPU nvidia. `SPARK_HOME` est optionnel (voir `.env.example`).

### Fichiers clés

```
backend/
  index.js      API conteneurs, système, déploiement GitHub (SSE), terminal WS, montage des routeurs
  gb10.js       /api/gb10 : état désiré/réel, défaut plafond GPU 2100 MHz, statuts de divergence
  cpufreq.js    lecture des gros cœurs X925 (scaling_max_freq / cur_freq via /host/sys)
  firmware.js   GET /api/firmware : cartes ConnectX (sysfs) + appareils fwupd et paquets clés (health.json)
  history.js    GET /api/history : échantillonneur 1 min (démarré par index.js) → JSONL par jour, purge 7 j,
                fenêtres 1h/6h/24h/7d réduites à 360 points (moyenne + max)
  audit.js      middleware (index.js) : chaque POST/PUT/PATCH/DELETE /api hors /preview → audit.jsonl ;
                GET /api/audit ; détails en liste blanche seulement
  health.js     GET /api/health : contrôles de santé (nvidia-smi, module chargé, runtimes Docker + health.json)
  memory.js     GET /api/gb10/memory : mémoire unifiée (meminfo + processus CUDA de nvidia-smi) ;
                POST /api/gb10/memory/drop-caches : dépose drop-caches.request pour l'hôte
  thermal.js    GET /api/gb10/thermal : ventilateurs ACPI, zones thermiques, versions BIOS/EC (lecture seule)
  storage.js    GET /api/gb10/storage : disques (/sys/block), partitions (mountinfo de l'hôte), espace libre (statfs),
                santé SMART NVMe (lit nvme-smart.json écrit par l'hôte), répartition de l'espace (diskUsage de health.json)
  reboot.js     GET/POST /api/gb10/reboot (+ /cancel) : redémarrage propre, dépose reboot.request / reboot.cancel
  apps.js       /api/apps : registre ComfyUI / opencode / Claude Code + pipeline d'édition
  skills.js     /api/skills : skills partagés opencode / Claude Code
  insights.js   /api/insights : moteur de constats ; rules.js = catalogue des règles
  ports.js      /api/ports : changer le port publié d'un conteneur (édite la ligne ports: du compose)
  hostports.js  ports d'écoute des conteneurs host-network via /proc
  cluster.js    /api/cluster : cette machine + sa voisine, écarts (buildChecks), modèles répartis (spanning) ;
                clusterlink.js = ports ConnectX (sysfs, débits), workloads.js = moteurs vus dans /proc
  peer.js       relais de cluster : processus du service compose `peer` (profil `cluster`)
  machine.js    /api/machine : identité machine (marque, modèle, série, OS…)
  updates.js    /api/updates : mises à jour apt (lit les fichiers écrits par l'hôte)
  metrics.js    métriques système / GPU / conteneurs
  *.test.js     tests node --test (fixtures dans backend/fixtures/)
frontend/src/
  App.tsx, components/Sidebar.tsx      navigation : GB10, Apps, Conteneurs, DGX Dashboard
  components/Gb10.tsx                  cartes de réglage (Désiré / Réel / badge)
  components/Apps.tsx, *Panel.tsx      onglets par app, SkillsPanel, Insights
host/
  gb10-tuning/  apply.py (+ test_apply.py), gb10-tuning.path/.service, gb10-thermal-monitor.service,
                gb10-drop-caches.path/.service (apply.py --drop-caches, à la demande),
                gb10-reboot.path/.service (apply.py --reboot : attend GPU calme puis systemctl reboot),
                gb10-poweroff.path/.service (apply.py --poweroff : même attente puis systemctl poweroff)
  dgx-updates/  dgx-updates.sh + .service + .timer (horaire)
  dgx-health/   dgx-health.py (+ test_dgx_health.py) + .service + .timer (15 min, du horaire) → health.json
  nvme-smart/   nvme-smart.py (+ test_nvme_smart.py) + .service + .timer (15 min) → nvme-smart.json
```

### Les deux flux hôte ↔ app

1. **Réglages GB10 (app → hôte)** : l'app écrit `/etc/gb10-tuning/state.json` → `gb10-tuning.path`
   déclenche `gb10-tuning.service` (oneshot root) → `apply.py` valide par **liste blanche stricte** et
   applique (argv construits en code, `shell=False`) → écrit `result.json` (liste `{key, status, detail}`),
   relu par l'app. Seuls les réglages explicitement posés sont persistés. Le vidage du cache de pages
   n'est pas un état : `drop-caches.request` (UUID seul) → `gb10-drop-caches.path` → `apply.py
   --drop-caches` → `drop-caches.result` ; 30 s minimum entre deux vidages réels. Même schéma pour le
   redémarrage : `reboot.request` → `gb10-reboot.path` → `apply.py --reboot` (attend ≤ 10 % / ≤ 60 °C sur
   3 mesures, 5 min max, annulable par `reboot.cancel`) → `reboot.result` → `systemctl reboot`. Clés : plafond GPU
   (`gpuClockLimitMhz`), plafond CPU X925 (`cpuBigCoreMaxMhz`, plancher 2808), persistance, swap,
   `vm.swappiness`, monitoring thermique. `GB10_STATE_DIR` / `GB10_DRY_RUN=1` pour tester sans `/etc`.
2. **Mises à jour système (hôte → app, sens unique)** : `dgx-updates.timer` écrit
   `/var/lib/spark-control-center/updates.json` ; l'app lit aussi
   `/var/lib/update-notifier/updates-available`. L'app n'installe rien. Même flux pour la santé SMART :
   `nvme-smart.timer` écrit `/var/lib/spark-control-center/nvme-smart.json` (nvme-cli, sinon smartctl), et
   `dgx-health.timer` écrit `health.json` (Xid via journalctl -k, DKMS, reboot-required, unités en échec, dpkg,
   firmware fwupd en cache, versions des paquets clés). On n'utilise **pas** l'API du DGX Dashboard (auth propre, `127.0.0.1` seulement).

### Cluster (machine ↔ machine)

L'app reste sur `127.0.0.1`. Le service `peer` (réseau hôte, sans montage ni privilège) écoute sur
`CLUSTER_BIND:8082` et n'accepte, avec `CLUSTER_TOKEN`, que `GET /status` (relit
`http://127.0.0.1:8081/api/cluster/node`) et `POST /power/{reboot,poweroff,cancel}` (→ `…/node/power`, mêmes
fichiers de demande que la carte « Reboot »). L'app interroge `CLUSTER_PEERS`. L'extinction a ses propres
fichiers (`poweroff.*`) : un ancien `apply.py` ne peut pas la prendre pour un redémarrage.
Pas de `ports:` lié à l'adresse du câble : Docker refuserait de démarrer le conteneur câble débranché, le
relais réessaie toutes les 10 s. Les lignes de commande des moteurs ne sortent jamais (clés d'API possibles).

## 4. Déploiement sur le GB10

- Checkout : **`~/spark-control-center`** (déplacé depuis `~/Téléchargements` le 2026-11-14). Dossier
  approuvé pour l'assistant sur l'appareil de Lionel : `/home/spark/spark-control-center`.
- Mise à jour de l'app : `cd ~/spark-control-center && git pull && docker compose up -d --build`
  → conteneur `spark-control-center-app-1`, UI sur `http://localhost:8081`.
- Côté hôte (installé par Lionel avec `sudo`, commandes exactes dans `README.fr.md`) :
  - `/usr/local/sbin/gb10-apply.py` (copie de `host/gb10-tuning/apply.py`) +
    `/etc/systemd/system/gb10-tuning.{path,service}` ; la version de la PR #4 est installée depuis le
    2026-11-13 (sauvegardes `.bak-20261113`).
  - `/usr/local/sbin/dgx-updates.sh` + `dgx-updates.{service,timer}`.
  - `/usr/local/sbin/nvme-smart.py` + `nvme-smart.{service,timer}` : PR #9 mergée, **installation par
    Lionel non confirmée** (commandes dans « Santé du stockage » du README).
  - `/usr/local/sbin/dgx-health.py` + `dgx-health.{service,timer}` : PR #12 mergée, **installation par
    Lionel non confirmée** ; la PR du point 5 modifie `dgx-health.py` (à réinstaller, unités inchangées).
  - `gb10-drop-caches.{path,service}` + `apply.py` avec `--drop-caches` : PR #10 mergée, **installation par
    Lionel non confirmée** (README, « Réglages GB10 »).
  - `gb10-reboot.{path,service}` + `apply.py` avec `--reboot`, et `dgx-health.service` modifié (`Nice=19`,
    I/O idle, `du` horaire) : PR du point 8, **à installer par Lionel après merge**.
  - Après un changement de `apply.py`, d'une unité ou de `dgx-updates.sh` : réinstaller puis
    `sudo systemctl daemon-reload`. Un `git pull` seul ne suffit pas pour ces fichiers.

## 5. Faits matériels vérifiés (GB10 de Lionel)

- Gros cœurs **Cortex-X925 = `cpu5-9`, `cpu15-19`**, max **3900 MHz** ; cœurs **A725 max 2808 MHz** ;
  pilote `cppc_cpufreq` (vérifié 2026-11-13).
- `nv-cpu-governor` : oneshot `Type=idle` au boot qui ne fait que `cpupower frequency-set -g performance` ;
  il ne touche pas `scaling_max_freq`. `gb10-tuning.service` est quand même `After=nv-cpu-governor.service`.
- GPU : horloges de départ 2418 MHz applicatif / 3003 MHz max ; `Power Limit: N/A` → le plafond d'horloge
  est le seul levier de puissance. Certains firmwares ignorent `nvidia-smi -lgc`, d'où la relecture.
- Cause des freezes sous charge : pic de puissance 14 W → 85 W (protection de surintensité), pas un
  throttle thermique.
- Machine : **Dell Pro Max with GB10** (carte 038RY7), pas la DGX Spark FE (P4242) : les pilotes
  ventilateurs communautaires visant la P4242 ne s'appliquent pas. **BIOS 5.36_5.0.0** (28/10/2026,
  installé le 2026-11-21), **EC `0x02000d00`** (lu par l'ESRT, GUID `78c7f535-…`).
- Depuis le BIOS 5.0 : deux ventilateurs ACPI `\_SB.FAN0/FAN1` (`PNP0C0B`, hwmon `acpi_fan`, ~2000 tr/min
  au repos) et un cooling device « Fan » 0–100 écrivable par root ; 7 zones ACPI (`TSOC`, `TS0E`, `TS0P`,
  `TS1E`, `TS1P`, `TGPU`, `TUNC`) avec un seul trip critique à 104,8 °C, aucun ventilateur lié : **l'EC
  ventile seul**. Test du 2026-11-23 : `cur_state` à 50 puis 100 (~40 s) sans hausse de tr/min observée
  côté app ni à l'oreille (Lionel) → **ignoré par l'EC : pas de pilotage des ventilateurs possible** avec
  ce firmware. À retester à chaque nouvelle version d'EC.
- Disque : **Micron 2500 2048 Go** NVMe (`nvme0n1`, firmware `25000102`), lien **PCIe Gen4 x4** (au
  maximum), `nvme0n1p1` = `/boot/efi` vfat 537 Mo, `nvme0n1p2` = `/` ext4 (vérifié 2026-11-23). Dans le
  conteneur, `/proc/1/root` est refusé (EACCES) : l'espace libre passe par `statfs` sur un bind mount de
  la même partition (`/etc/gb10-tuning`).

- **Cluster (relevé du 2026-12-31, lecture seule)** : un câble QSFP sur le port 1. `promaxgb10-95c7` =
  10.100.0.2 (`enp1s0f1np1`) et 10.100.1.2 (`enP2p1s0f1np1`) ; `gb10-demo` = 10.100.0.1 et 10.100.1.1. 200 Gb/s
  négociés, MTU 1500, RoCE actif, firmware 28.50.1002, SSH sans mot de passe entre elles. Même DGX OS (OTA
  7.6.0), noyau 7.0.0-1028-nvidia, pilote 580.196.11. Aucun modèle réparti ce jour-là : SGLang (`--tp-size=1`)
  sur `gb10-demo` seule. Alias SSH NVIDIA Sync depuis le PC W11 : `gb10` et `gb10-demo`, utilisateur `spark`.
- Ces deux GB10 donnent le GPU aux conteneurs par **CDI** : pas de runtime Docker `nvidia`, et c'est normal.
- Une prise QSFP = deux interfaces (`enp1s0fX`, `enP2p1s0fX`), chacune derrière un PCIe Gen5 x4 : les deux
  doivent avoir une adresse, leurs 200 Gb/s ne s'additionnent pas. Le trafic RDMA n'apparaît que dans
  `infiniband/*/ports/1/counters`, le TCP/IP que dans `net/*/statistics`.

## 6. Décisions prises

**Module Agents (OpenClaw + Hermes via NemoClaw)** — décisions de Lionel du 2026-09-24, détaillées dans
`docs/cadrage-module-agents.md` (branche `cadrage/module-agents`, PR #1) :
- Une **seule route d'inférence partagée** (un gateway) par les deux agents pour le MVP ; l'UI devra plus
  tard permettre d'ajouter/créer un second gateway (rattacher un agent recrée son sandbox : destructif, job
  confirmé).
- Les UIs d'agent (OpenClaw) sont servies sur une **origine séparée** (port dédié derrière Tailscale Serve)
  et intégrées en **iframe**, `frame-ancestors` limité au control center, bouton « ouvrir dans un onglet ».
  **Jamais** de proxy same-origin `/agents/<id>/ui/` : le contenu de l'agent atteindrait l'API de l'app,
  qui a `docker.sock` (= root).
- **Hermes** : intégration via son API + lien vers son dashboard.
- Faits d'exploration : les sandboxes sont des conteneurs Docker simples (pas de k3s), dockerode suffit pour
  état/logs, start/stop passent par la CLI `nemoclaw` (sortie JSON), l'UI OpenClaw envoie
  `X-Frame-Options: DENY`, configs dans des volumes Docker.

**Portage de MyDGX** (`yadox666/MyDGX`, licence MIT, backend Python → réimplémenté en Node) — choix de
Lionel du 2026-12-11 : **lot 1 « machine et santé » seulement**. Ordre : (1) santé SMART NVMe, (2) carte
mémoire unifiée + vidage du cache de pages via `apply.py`, (3) préréglages GPU 2200 / 1800, (4) centre de
santé (DGX OS, CUDA, pilote, DKMS, nvidia-container-toolkit, erreurs Xid), (5) mises à jour firmware
(fwupd, ConnectX-7), (6) historique de télémétrie 1 h–7 j (rend l'app avec état : SQLite, Node 22+),
(7) journal d'audit, (8) répartition de l'espace disque et redémarrage après refroidissement GPU (Lionel,
2026-12-11 : bouton dans l'app avec confirmation, il accepte que toute personne qui ouvre l'app puisse
redémarrer). Écartés :
profils multi-modèles, gateway OpenAI, téléchargement de modèles, chat, labo IA, app macOS, installeur SSH.

**Historique de télémétrie** (Lionel, 2026-12-11) : fichiers JSONL par jour dans un volume Docker nommé,
purgés après 7 jours ; pas de SQLite, l'image reste en Node 20.

**Autres** : pas d'authentification en v1 (bind localhost, pas de CORS, WebSocket filtré sur `Origin`) ;
conteneur non privilégié ; défaut plafond GPU 2100 MHz, CPU 3000 MHz suggéré.

**Cluster** (Lionel, 2027-01-01) : boutons redémarrer et éteindre sur **chaque** machine depuis la page Cluster,
voisine comprise. C'est la seule écriture permise entre les deux machines.

## 7. État actuel (2027-01-01)

| PR | Branche | État |
|---|---|---|
| #PRNUM Boutons d'alimentation du cluster | `claude/project-thread-nyr932` | Ouverte. Redémarrer / éteindre chaque machine depuis la page Cluster. Après merge : rebuild sur les deux, puis `apply.py` + unités `gb10-reboot.*` et `gb10-poweroff.*` avec `sudo` sur les deux, test « ⏳ alimentation » du changelog. |
| #16 Cluster de deux GB10 | `claude/project-thread-nyr932` | **Mergée** 2027-01-01 (`eeca82a`), déployée sur les deux GB10 (`main`). Page « Cluster », relais `peer`, règle `cluster-health`. Installée depuis la branche sur les deux GB10 le 2026-12-31 (`.env` en place), essai concluant. Reste à voir : un vrai modèle réparti et le trafic RDMA. |
| #15 Espace disque + redémarrage | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`6d53e02`). Lot 1 MyDGX, point 8 (dernier). Répartition du disque racine dans la carte Storage (`du` horaire dans `dgx-health.py`) + carte « Reboot » (`apply.py --reboot`, unités `gb10-reboot.*`). Après merge : réinstaller `dgx-health.py`/`.service` et `apply.py`, installer les unités, jouer le test « ⏳ espace disque et redémarrage ». |
| #14 Journal d'activité | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`945def5`). Lot 1 MyDGX, point 7. Middleware d'audit + carte « Activity log » en bas de la page GB10. Rebuild seul, aucun fichier hôte. |
| #13 Firmware + historique | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`d149415`). Lot 1 MyDGX, points 5 et 6 (historique de télémétrie JSONL, volume `scc-data`, ajouté à la même PR). Carte « Firmware » (fwupd + mises à jour en attente, ConnectX via sysfs, versions installées repliables) + `GET /api/firmware` + règle `firmware-update-pending`. `dgx-health.py` étendu : le réinstaller après merge. |
| #12 Centre de santé | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`d83b67e`). Lot 1 MyDGX, point 4. Carte « Platform health » + `GET /api/health` + timer hôte `dgx-health` + règle Insights `platform-health`. Après merge : installer le timer, jouer le test « ⏳ centre de santé » du changelog. |
| #11 Préréglages GPU | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`17bd97c`). Lot 1 MyDGX, point 3. Boutons « Balanced · 2200 » / « Efficient · 1800 » qui remplissent le champ du plafond GPU (Apply reste nécessaire). Frontend seul : un rebuild suffit. |
| #10 Mémoire unifiée | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`927874a`). Lot 1 MyDGX, point 2. Carte « Unified memory » + bouton « Drop page cache » (`apply.py --drop-caches`, nouvelles unités `gb10-drop-caches.*`). Après merge : réinstaller `apply.py`, installer les unités, jouer le test « ⏳ mémoire unifiée » du changelog. |
| #9 Santé SMART NVMe | `claude/project-thread-yeefdq` | **Mergée** 2026-12-11 (`25a0591`). Lot 1 MyDGX, point 1. Timer hôte `nvme-smart` + bloc « Health (SMART) » dans la carte Storage + règle `nvme-health`. Après merge : installer le timer avec `sudo` et jouer le test « ⏳ santé SMART » du changelog. |
| #4 Plafond CPU X925 | `claude/project-thread-87ri6q` | **Mergée** 2026-11-13, déployée sur le GB10 le 2026-11-14. **Jamais appliquée** : Lionel doit cliquer `Apply` à 3000 dans la carte « CPU clock cap » puis suivre le protocole « ⏳ TEST EN ATTENTE — plafond CPU » du changelog. |
| #8 Carte « Storage » | `claude/project-thread-minxlp` | **Mergée** 2026-11-23, déployée sur le GB10 (rendu vérifié). Lecture seule : modèle, techno, interface, capacité, espace libre par partition. |
| #7 Carte « Thermal & fans » | `claude/project-thread-glt4i6` | **Mergée** 2026-11-23. Lecture seule ; pilotage des ventilateurs écarté (l'EC ignore `cur_state`). |
| #6 Handover | `claude/project-thread-xxhyez` | **Mergée** 2026-11-23. |
| #5 Màj en locale fr + badges | `claude/project-thread-yb6hsc` | **Mergée**. Compteurs/liste apt lus avec `LC_ALL=C` (un GB10 en `fr_FR` affichait « à jour » à tort) ; badge « Configured » et mention de la valeur suggérée sur les plafonds. Après merge : réinstaller `dgx-updates.sh` sur l'hôte. |
| #3 Montage `.claude.json` | `claude/project-thread-iwzm9h` | Ouverte. Empêche Docker de créer `~/.claude.json` en répertoire. |
| #2 Benchmarks AIPerf | `claude/clever-volta-bglwf1` | Ouverte, antérieure à #4 (à rebaser). |
| #1 Cadrage module Agents | `cadrage/module-agents` | Ouverte, document seul, antérieure à #4. |
| — | `claude/magical-goldberg-naini4` | Pas de PR : #2 + exploration OpenClaw/Hermes dans Apps (panneaux, édition des fichiers markdown). Antérieure à #4. |

Tests réels en attente sur le GB10 : plafond GPU (protocole du 2026-09-12 dans le changelog, jamais joué),
plafond CPU (protocole du 2026-11-13), santé SMART, mémoire unifiée, centre de santé et firmware (protocoles du 2026-12-11).

Les sorties brutes de l'exploration NemoClaw (`docs/exploration-agents/`) n'ont jamais été commitées et
n'apparaissaient plus dans `~/spark-control-center` au 2026-11-23 (sans doute restées dans l'ancien
checkout de `~/Téléchargements`) ; l'essentiel est repris dans le document de cadrage.

## 8. Travaux candidats

- Cluster : régler la machine voisine (plafonds, conteneurs) depuis une seule interface (non décidé) ; lancer un modèle réparti depuis l'app ; mesurer le débit réel du lien.
- Scaffold de dev Docker (`docker-compose.dev.yml`).
- Conflits de ports avec les **processus hôte** (étendre `hostports.js`, aujourd'hui limité aux conteneurs
  host-network ; la règle `container-port-conflict` existe déjà dans `rules.js`).
- Diagnostics des pièges connus dans `rules.js` (ex. alerte sur la zone thermique la plus chaude de
  `/sys/class/thermal` : la machine peut s'éteindre vers 90 °C sans log, idée du fil NVIDIA 387929).
- Test manuel du plafond GPU sur le GB10 (voir plus haut). Le fil NVIDIA situe l'optimum Wh/token vers
  1800 MHz.
- Module Agents : planification pas encore commencée.
- Lot 1 MyDGX terminé avec la PR #15. Lot 2 (couche IA : moteurs, gateway, profils, téléchargements,
  benchmarks) écarté par Lionel le 2026-12-11, à rediscuter seulement s'il le demande.

## 9. Tester

```bash
cd backend && node --test               # suite backend, aucune installation hors npm
python3 host/gb10-tuning/test_apply.py  # script root côté hôte
python3 host/nvme-smart/test_nvme_smart.py  # snapshot SMART côté hôte
cd frontend && npm run build && npm run lint
```

Dev local hors Docker : `backend` → `npm start` (3001), `frontend` → `npm run dev` (5173, proxy `/api`).
