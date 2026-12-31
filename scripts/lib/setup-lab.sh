# shellcheck shell=bash
# The laboratory of the guided setup (ADR 0135, ADR 0136): what scripts/test-setup-servers.sh sets up a
# church in, on one computer that can run virtual ones.
#
#   - servers: virtual machines with Ubuntu's own server image as Canonical publishes it, pinned by its
#     digest, and nothing of this test's in it but a key to log in with. Each has its own kernel,
#     systemd, clock and disk, so its power can be cut, and is, by ending the machine;
#   - a storage machine: a container that shares folders and announces itself, as a church's does;
#   - phones: the browser image that scripts/test-setup-page.sh uses, one for each step, with a memory of
#     its own for each device (surfaces/setup/scripts/person.mjs says what a person does with it);
#   - and where a run asks for it, GitHub as it will be once this commit is released (lab_github).
#
# All of them are on one private network, which Docker makes and leads to the internet. A phone finds a
# `.local` name as every device does, by asking the network, so a server that doesn't answer to its name
# can't be opened. Nothing of an installation is stood in for, and nothing is changed on a server except
# through setup or its installer, or by a power cut. Where that isn't so, the run says it.
#
# Needs root, KVM, Docker, qemu-system-x86_64, qemu-img, genisoimage, ssh and jq. Everything has this run's
# project name and is removed at the end; what is kept is in "$lab_evidence". LAB_LOCAL is a file with
# other functions or values than these, for a computer that is not like CI's: without KVM, say, or one
# that reaches the internet through a proxy.

lab_server_image=https://cloud-images.ubuntu.com/releases/noble/release-20261213/ubuntu-24.04-server-cloudimg-amd64.img
lab_server_digest=ce8aacfc51dca2628edf87901336f21d0443bb9961d8523e727f33d76c2c77e2
# TEST-ONLY. The storage's login, with a quote and a comma as people's passwords have, and the owner's own. Each
# laboratory has others: these are looked for everywhere on a server, which has this repository's tests too.
lab_login=keeper
lab_password="maple, orbit \"tin\" $(openssl rand -hex 4)"
lab_owner_password="seven quiet lanterns $(openssl rand -hex 4)"
# What was shown or typed on the way, besides: each pairing code, and a later password of the storage's.
lab_said_aloud=()
declare -A lab_address=() lab_pid=() lab_reads=()
# Names that the church's own DNS has, and the server each leads to.
declare -A lab_names=()
lab_accel=(-accel kvm -cpu host)
lab_github_image=""
# How many times as long as on KVM everything may take.
lab_patience=1

lab_say() { printf '==> %s %s\n' "$(date -u +%H:%M:%S)" "$*"; }
lab_fail() {
  printf 'setup-lab: %s\n' "$*" >&2
  exit 1
}

# lab_begin <this repository> <directory for the evidence>
lab_begin() {
  local tool
  lab_repository="$1"
  lab_evidence="$2"
  [[ "$(id -u)" == 0 ]] || lab_fail "run this as root."
  for tool in docker qemu-system-x86_64 qemu-img genisoimage ssh ssh-keygen curl jq; do
    command -v "$tool" >/dev/null || lab_fail "${tool} is required."
  done
  [[ -f "${lab_repository}/surfaces/setup/dist/page/index.html" ]] ||
    lab_fail "build the setup page first: pnpm --filter '@ekklesia/setup...' run build"
  [[ "${lab_accel[1]}" != kvm* || -w /dev/kvm ]] ||
    lab_fail "this computer offers no virtual machines (/dev/kvm)."
  lab_project="$(ci_project_name setup-lab)"
  lab="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-setup-lab.XXXXXXXX")"
  mkdir -p "$lab_evidence" "$lab/devices" "$lab/kits"
  # What GitHub Pages serves: the page of `main`, and beside it each release's own.
  cp -R "${lab_repository}/surfaces/setup/dist/page" "$lab/pages"
  # The browser image's own user, who is not root.
  chown 1000:1000 "$lab/devices" "$lab/kits"
  chmod 755 "$lab"
  trap lab_end EXIT
  ssh-keygen -q -t ed25519 -N "" -C setup-lab -f "$lab/key"

  lab_say "The church's network and its storage"
  # Not one of the addresses that the servers' own Docker takes for its networks.
  lab_network="10.213.$((RANDOM % 254 + 1))"
  docker network create --label "${EKKLESIA_CI_LABEL}=${lab_project}" --subnet "${lab_network}.0/24" \
    "$lab_project" >/dev/null
  lab_bridge="br-$(docker network inspect --format '{{.Id}}' "$lab_project" | cut -c1-12)"
  lab_storage_image="${lab_project}:storage"
  docker build --quiet --file "${lab_repository}/scripts/setup-lab-storage.Dockerfile" \
    --label "${EKKLESIA_CI_LABEL}=${lab_project}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" \
    --tag "$lab_storage_image" "$lab_repository" >/dev/null
  docker run --detach --name "${lab_project}-storage" --hostname church-nas \
    --label "${EKKLESIA_CI_LABEL}=${lab_project}" --network "$lab_project" \
    --env "LAB_LOGIN=${lab_login}" --env "LAB_PASSWORD=${lab_password}" "$lab_storage_image" >/dev/null

  lab_say "The servers' own system, and the phones' browser"
  lab_system
  # One pin, that script's: it is the version that the page's own tests drive.
  lab_browser="$(sed -n 's/^browser_image="\(.*\)"$/\1/p' "${lab_repository}/scripts/test-setup-page.sh")"
  docker image inspect "$lab_browser" >/dev/null 2>&1 || docker pull --quiet "$lab_browser" >/dev/null
}

# lab_system: sets lab_image, the disk that each new server's begins as.
lab_system() {
  lab_image="$lab/server.img"
  curl --fail --silent --show-error --location --retry 3 --output "$lab_image" "$lab_server_image"
  sha256sum --check --status <<<"${lab_server_digest}  ${lab_image}" ||
    lab_fail "the server image is not the one that is pinned."
}

# lab_end: keeps what the servers say, and removes everything.
lab_end() {
  local status=$? server
  trap - EXIT
  set +e
  for server in "${!lab_pid[@]}"; do
    lab_keep "$server"
    ((status == 0)) || lab_why "$server"
    kill -KILL "${lab_pid[$server]}" 2>/dev/null
    wait "${lab_pid[$server]}" 2>/dev/null
    ip link delete "$(lab_tap "$server")" 2>/dev/null
  done
  for server in "$lab"/devices/*/; do
    [[ -d "$server" ]] || continue
    server="$(basename "$server")"
    mkdir -p "${lab_evidence}/screens-${server}"
    cp "$lab/devices/${server}/screens/"* "${lab_evidence}/screens-${server}/" 2>/dev/null
  done
  docker logs "${lab_project}-storage" >"${lab_evidence}/storage.log" 2>&1
  [[ -z "$lab_github_image" ]] || docker logs "${lab_project}-github" >"${lab_evidence}/github.log" 2>&1
  docker ps --all --quiet --filter "label=${EKKLESIA_CI_LABEL}=${lab_project}" | xargs -r docker rm --force >/dev/null 2>&1
  docker network rm "$lab_project" >/dev/null 2>&1
  docker image rm --force "$lab_storage_image" ${lab_github_image:+"$lab_github_image"} >/dev/null 2>&1
  rm -rf -- "${lab:?}"
  [[ -z "${SUDO_UID:-}" ]] || chown -R "${SUDO_UID}:${SUDO_GID:-$SUDO_UID}" "$lab_evidence"
  exit "$status"
}

# lab_keep <server>: its record, which outlives it.
lab_keep() {
  local to="${lab_evidence}/$1"
  mkdir -p "$to"
  cp "$lab/$1.console" "$to/console.log"
  lab_answers "$1" || return 0
  lab_run "$1" 'journalctl --no-pager --output short-iso' >"$to/journal.log"
  lab_run "$1" 'docker ps --all; systemctl list-timers --all --no-pager; cat /var/lib/ekklesia-setup/state' >"$to/state.log" 2>&1
  # What a service says that doesn't stay up, or isn't well.
  lab_run "$1" 'for of in health=unhealthy health=starting status=restarting status=exited; do
      docker ps --all --filter "name=^ekklesia-main" --filter "$of" --format "{{.Names}}"
    done | sort -u | while read -r name; do echo "==> $name"; docker logs --tail 40 "$name" 2>&1; done' </dev/null >"$to/services.log"
  lab_run "$1" 'tar -C / -c var/lib/ekklesia-setup/logs 2>/dev/null' | tar -x -C "$to" --strip-components 3
}

# lab_why <server>: the ends of its records, for whoever reads the run's own log alone.
lab_why() {
  local to="${lab_evidence}/$1" last
  last="$(find "$to/logs" -type f 2>/dev/null | sort | tail -n 1)"
  lab_say "What ${1}'s own records end with"
  [[ -z "$last" ]] || tail -n 30 "$last"
  grep -E ' (containerd|docker|dockerd|systemd)\[' "$to/journal.log" 2>/dev/null | grep -iE 'docker|containerd|ekklesia|fail' | tail -n 40
  cat "$to/state.log" "$to/services.log" 2>/dev/null
}

lab_tap() { printf 'ekl%s%s' "$(($$ % 100000))" "$1" | cut -c1-15; }

# lab_server <name>: a new server, switched on, that has just been given an address.
lab_server() {
  local server="$1" number=$((${#lab_address[@]} + 201)) dns
  lab_say "A new server: ${server}"
  lab_address[$server]="${lab_network}.${number}"
  dns="$(awk '$1 == "nameserver" && $2 !~ /^127\.|:/ { print $2; exit }' /run/systemd/resolve/resolv.conf /etc/resolv.conf 2>/dev/null || true)"
  mkdir "$lab/$server"
  printf 'instance-id: %s-%s\n' "$lab_project" "$server" >"$lab/$server/meta-data"
  cat >"$lab/$server/user-data" <<DATA
#cloud-config
hostname: ${server}
disable_root: false
users:
  - name: root
    ssh_authorized_keys: ["$(<"$lab/key.pub")"]
DATA
  cat >"$lab/$server/network-config" <<DATA
version: 2
ethernets:
  church:
    match: {macaddress: "$(lab_mac "$number")"}
    addresses: [${lab_address[$server]}/24]
    routes: [{to: default, via: ${lab_network}.1}]
    nameservers: {addresses: [${dns:-1.1.1.1}]}
DATA
  genisoimage -quiet -output "$lab/$server.iso" -volid cidata -joliet -rock "$lab/$server"
  qemu-img create -q -f qcow2 -b "$lab_image" -F qcow2 "$lab/$server.qcow2" 40G
  ip tuntap add dev "$(lab_tap "$server")" mode tap
  ip link set "$(lab_tap "$server")" master "$lab_bridge" up
  lab_power_on "$server"
  lab_run "$server" 'cloud-init status --wait >/dev/null' || true
}

lab_mac() { printf '52:54:00:ec:%02x:%02x' "$(($$ % 256))" "$1"; }

lab_power_on() { # <server>
  local server="$1" number="${lab_address[$1]##*.}" second
  qemu-system-x86_64 -name "${lab_project}-${server}" -machine q35 "${lab_accel[@]}" \
    -smp "${LAB_PROCESSORS:-3}" -m "${LAB_MEMORY:-6144}" -display none -serial "file:$lab/$server.console" \
    -drive "file=$lab/$server.qcow2,if=virtio,cache=unsafe" -drive "file=$lab/$server.iso,if=virtio,format=raw" \
    -netdev "tap,id=church,ifname=$(lab_tap "$server"),script=no,downscript=no" \
    -device "virtio-net-pci,netdev=church,mac=$(lab_mac "$number")" >"$lab/$server.qemu" 2>&1 &
  lab_pid[$server]=$!
  for ((second = 0; ; second += 5)); do
    ! lab_answers "$server" || return 0
    kill -0 "${lab_pid[$server]}" 2>/dev/null || lab_fail "${server} stopped: $(<"$lab/$server.qemu")"
    ((second < 300 * lab_patience)) || lab_fail "${server} didn't start."
    sleep 5
  done
}

# lab_power_off <server>: its power is cut. Nothing on it is asked, and nothing is written any more.
lab_power_off() {
  lab_say "Power cut: $1"
  kill -KILL "${lab_pid[$1]}"
  wait "${lab_pid[$1]}" 2>/dev/null || true
}

# lab_cable <server> pulled | plugged: its network cable. What runs on it goes on either way.
lab_cable() {
  local state=up
  [[ "$2" != pulled ]] || state=down
  lab_say "The network cable of $1 is $2"
  ip link set "$(lab_tap "$1")" "$state"
}

lab_ssh() { # <server> <seconds to connect> <command> [-tt, for a terminal]
  ssh ${4:+"$4"} -i "$lab/key" -o BatchMode=yes -o ConnectTimeout="$2" -o LogLevel=ERROR \
    -o ServerAliveInterval=15 -o ServerAliveCountMax=20 -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="$lab/known" "root@${lab_address[$1]}" "$3"
}
lab_answers() { lab_ssh "$1" 5 true </dev/null 2>/dev/null; }
# lab_run <server> <command>: as its administrator would, at its own screen.
lab_run() { lab_ssh "$1" 30 "$2"; }

# lab_terminal <server> <command>: as its administrator would, at a terminal. They write down what it shows, type
# it back, and type it again whenever it is asked for: the recovery kit's code, or with a release before the kit
# both values of two recovery records, from each of two copies. They confirm what replaces the installation's
# data by its name. It prints what the terminal showed, but no line with one of those values or the storage's
# password.
lab_terminal() {
  local LC_ALL=C from to screen said="" shown="" part status typed=0 values=()
  local number='\b[A-Z0-9]{5}(-[A-Z0-9]{1,5})+' code='([A-Z2-7]{4}-){7}[A-Z2-7]{4}'
  coproc lab_screen { lab_ssh "$1" 30 "$2" -tt 2>&1; }
  # shellcheck disable=SC2154 # Set by coproc.
  screen="$lab_screen_PID"
  exec {from}<&"${lab_screen[0]}" {to}>&"${lab_screen[1]}"
  while true; do
    status=0 part=""
    IFS= read -r -d "" -t 1 -u "$from" part || status=$?
    said+="$part" shown+="$part"
    case "$said" in
    *"type the code back from your copy. ")
      grep -oE "$code" <<<"$said" >"$lab/kit-code" || lab_fail "the recovery kit doesn't show its code."
      said=""
      echo >&"$to"
      ;;
    *"(8 groups of 4): ")
      said=""
      cat -- "$lab/kit-code" >&"$to"
      ;;
    *"Type the instance's name, main, to "*": ")
      said=""
      echo main >&"$to"
      ;;
    *"type each value back from each copy. ")
      mapfile -t values < <(grep -oE "${number} +check code" <<<"$said" | grep -oE "^${number}")
      ((${#values[@]} == 2)) || lab_fail "a recovery record doesn't show its two values."
      typed=0 said=""
      echo >&"$to"
      ;;
    *", as written on copy "[12]" ("*"): ")
      said=""
      printf '%s\n' "${values[typed % 2]}" >&"$to"
      typed=$((typed + 1))
      ;;
    esac
    # 1 is the end of it; above 128, nothing more for a second.
    ((status == 0 || status > 128)) || break
  done
  exec {from}<&- {to}>&-
  status=0
  wait "$screen" || status=$?
  tr -d '\r' <<<"$shown" | grep -vE "${number}|${code}" | grep -vF -- "$lab_password" || true
  return "$status"
}

# lab_code <server>: this commit on it, as the setup line would fetch it.
lab_code() {
  [[ -d "$lab/code" ]] ||
    git -c "safe.directory=*" clone --quiet --depth 1 "file://${lab_repository}" "$lab/code"
  tar -C "$lab/code" --owner 0 --group 0 -c . | lab_run "$1" 'mkdir -p /root/ekklesia && tar -C /root/ekklesia -x --warning=no-timestamp'
}

# lab_setup <server> [line]: what a church runs there, from this commit. Sets lab_link and lab_shown_code.
# With `line` it is the line itself, which gets everything from GitHub (lab_github) but its own first step.
lab_setup() {
  local shown="${lab_evidence}/$1-setup.log" start=(/root/ekklesia/deploy/ekklesia-setup start --development)
  local from=/dev/null
  lab_say "The setup line on $1"
  [[ -z "${2-}" ]] || start=(bash) from="${lab_repository}/setup"
  # The code is for whoever stands before the screen, and no record of this run has it.
  lab_run "$1" "${start[*]}" <"$from" | tee "$lab/shown" | sed 's/^  Code  .*/  Code  (shown)/' | tee -a "$shown"
  lab_link="$(grep -o 'https://[^ ]*#[^ ]*' "$lab/shown" | tail -1)"
  lab_shown_code="$(sed -n 's/^  Code  //p' "$lab/shown" | tail -1)"
  [[ -n "$lab_link" && -n "$lab_shown_code" ]] || lab_fail "setup didn't open on $1."
  lab_said_aloud+=("$lab_shown_code")
}

# lab_github <published version>: GitHub, as a server would find it if the commit under test were released
# now, as the version after the newest one (lab_candidate). It has that release and the published one, each at
# its own commit, so all it stands in for is what an unpublished release can't have: its place on GitHub, and
# the signature of GitHub's workflow. That is why both are signed by the test here
# (scripts/lib/installer-github.ts says how). A server uses the real GitHub until lab_to_github.
lab_github() {
  local newest name of="${lab_repository}/scripts/lib"
  local git=(git -c "safe.directory=*" -C "$lab_repository") options=()
  lab_say "GitHub, with a release of this commit"
  [[ "$("${git[@]}" rev-parse --is-shallow-repository)" == false ]] ||
    lab_fail "this needs the whole history and its tags: git fetch --unshallow --tags"
  newest="$("${git[@]}" tag --list 'v*' --sort=-version:refname | awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ && !found++ { print substr($0, 2) }')"
  [[ -n "$newest" ]] || lab_fail "this repository has no release's tag."
  lab_candidate="${newest%.*}.$((${newest##*.} + 1))"
  mkdir "$lab/github"
  "${git[@]}" clone --quiet --no-local "file://${lab_repository}" "$lab/github/releases"
  EKKLESIA_TEST_PROJECT="$lab_project" EKKLESIA_CI_LABEL="$EKKLESIA_CI_LABEL" \
    bash "$of/installer-test-host.sh" github-tls "$lab/github" >/dev/null
  lab_github_image="${lab_project}:github"
  docker build --quiet --label "${EKKLESIA_CI_LABEL}=${lab_project}" --label "${EKKLESIA_CI_CREATED_LABEL}=$(date +%s)" \
    --tag "$lab_github_image" - <"$of/installer-github.Dockerfile" >/dev/null
  options=(--cases candidate --published "$1" --version "$lab_candidate" --network host
    --tls-key /github/server.key --tls-cert /github/server.crt --ca /github/ca.crt --release-checkout /github/releases
    --verifier /github/verifier.tar.gz --out /github/made.json)
  docker run --detach --name "${lab_project}-github" --label "${EKKLESIA_CI_LABEL}=${lab_project}" --network "$lab_project" \
    --volume "${lab_repository}:${lab_repository}:ro" --volume "$lab/github:/github" --workdir "$lab_repository" \
    "$lab_github_image" sh -ec 'node deploy/scripts/release-authorization.mjs acquire /github/verifier.tar.gz
      exec node scripts/lib/installer-github.ts "$@"' github "${options[@]}" >/dev/null
  lab_wait 5 "GitHub has its releases" lab_github_ready
  # Every name that the installer reaches it by.
  lab_github_hosts="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${lab_project}-github")"
  for name in github.com api.github.com objects.githubusercontent.com release-assets.githubusercontent.com; do
    lab_github_hosts+=" $name"
  done

  # As each release publishes its own page.
  mkdir "$lab/build"
  docker run --rm --user 0:0 --label "${EKKLESIA_CI_LABEL}=${lab_project}" --env "SETUP_PAGE=${lab_candidate}" \
    --volume "${lab_repository}:${lab_repository}:ro" --volume "$lab/build:${lab_repository}/surfaces/setup/dist" \
    "$lab_browser" node "${lab_repository}/surfaces/setup/scripts/build-page.mjs"
  mv -- "$lab/build/page" "$lab/pages/${lab_candidate}"
}
lab_github_ready() {
  [[ ! -s "$lab/github/made.json" ]] || return 0
  [[ "$(docker inspect --format '{{.State.Running}}' "${lab_project}-github")" == true ]] || {
    docker logs --tail 40 "${lab_project}-github" >&2
    lab_fail "GitHub could not be stood in for."
  }
  return 1
}

# lab_to_github <server>: there, GitHub's names lead to that one, and its certificate is trusted.
lab_to_github() {
  lab_run "$1" 'cat >/usr/local/share/ca-certificates/lab-github.crt && update-ca-certificates >/dev/null 2>&1' <"$lab/github/ca.crt"
  lab_run "$1" 'cat >>/etc/hosts' <<<"$lab_github_hosts"
}
# lab_from_github <server>: that is undone, and GitHub's names lead to GitHub itself there.
lab_from_github() {
  lab_run "$1" 'rm /usr/local/share/ca-certificates/lab-github.crt && update-ca-certificates --fresh >/dev/null 2>&1' </dev/null
  lab_run "$1" 'grep -vxF -f /dev/stdin /etc/hosts >/root/hosts; cat /root/hosts >/etc/hosts && rm /root/hosts' <<<"$lab_github_hosts"
}

# lab_find <name>: the address that the church's network has for it now, or nothing.
lab_find() {
  if [[ -n "${lab_names[$1]-}" ]]; then
    echo "${lab_address[${lab_names[$1]}]}"
    return
  fi
  docker exec "${lab_project}-storage" avahi-resolve-host-name -4 "$1" 2>/dev/null | awk '{ print $2 }'
}

# lab_storage_address: the storage's own address, for somebody who types it instead of choosing what was found.
lab_storage_address() {
  docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${lab_project}-storage"
}

# lab_storage_password <password>: from now on that is the login's on the storage, and the old one no more.
lab_storage_password() {
  printf '%s\n%s\n' "$1" "$1" | docker exec --interactive "${lab_project}-storage" smbpasswd -s "$lab_login" >/dev/null
  lab_said_aloud+=("$1")
}

# lab_node <script> [argument ...]: one of this commit's, with the kits that were saved in /kits.
lab_node() {
  docker run --rm --init --user 1000:1000 --label "${EKKLESIA_CI_LABEL}=${lab_project}" \
    --volume "${lab_repository}:${lab_repository}:ro" --volume "$lab/kits:/kits:ro" --workdir "$lab_repository" \
    "$lab_browser" node "$@"
}

# lab_paper <kit>: prints the kit in "$lab/kits/<kit>.pdf", and says in <kit>.txt what its page shows. The
# paper has nothing of what the file carries for a computer, and that is looked at. For somebody who has only
# the paper; lab_node says whether it shows what the file has.
lab_paper() {
  docker exec --interactive "${lab_project}-storage" bash -euo pipefail -c '
    umask 077; at="$(mktemp -d)"; trap "rm -rf -- \"$at\"" EXIT; cat >"$at/kit"
    grep -aq "^%recovery-kit-v1 " "$at/kit"; pdftocairo -pdf "$at/kit" "$at/paper"
    if grep -aq "recovery-kit" "$at/paper"; then echo "the paper carries what the file does" >&2; exit 1; fi
    pdftotext -layout "$at/paper" -' <"$lab/kits/$1.pdf" >"$lab/kits/$1.txt" || lab_fail "the kit could not be printed."
  lab_node surfaces/setup/scripts/paper.mjs "/kits/$1.txt" "/kits/$1.pdf" || lab_fail "the kit's page is not right."
}

# lab_known: everything that was typed, shown or saved so far and no server may keep in the open, one a line.
# Kits and codes are here as a page writes them, too, in their groups and without.
lab_known() {
  printf '%s\n' "$lab_password" "$lab_owner_password" "${lab_said_aloud[@]}" "${lab_said_aloud[@]//-/}"
  # shellcheck disable=SC2016 # JavaScript's.
  lab_node --input-type=module --eval '
    import { readdirSync, readFileSync } from "node:fs";
    import { readRecoveryKitFile } from "./packages/setup-link/dist/index.js";
    for (const file of readdirSync("/kits").filter((name) => name.endsWith(".pdf"))) {
      const { code } = readRecoveryKitFile(readFileSync(`/kits/${file}`));
      console.log(`${code}\n${code.match(/.{4}/g).join("-")}`);
    }'
}

# lab_person <device> <what to do> [option ...]: see surfaces/setup/scripts/person.mjs. Names of the
# church's that the network answers to, `lab_reads`, are what the phone knows.
lab_person() {
  local device="$1" name address hosts=()
  shift
  for name in "${!lab_reads[@]}"; do
    address="$(lab_find "$name")"
    [[ -z "$address" ]] || hosts+=(--add-host "${name}:${address}")
  done
  docker run --rm --init --ipc host --network host --user 1000:1000 --workdir /tmp --env HOME=/tmp \
    --label "${EKKLESIA_CI_LABEL}=${lab_project}" "${hosts[@]}" \
    --volume "${lab_repository}:${lab_repository}:ro" --volume "$lab/devices:/devices" --volume "$lab/kits:/kits" \
    --volume "$lab/pages:/pages:ro" "$lab_browser" node "${lab_repository}/surfaces/setup/scripts/person.mjs" \
    --password "$lab_owner_password" --storage-password "$lab_password" "$@" \
    --pages /pages --device "/devices/${device}" --minutes "$((30 * lab_patience))" 2>&1 | tee -a "${lab_evidence}/${device}.log"
  return "${PIPESTATUS[0]}"
}

# lab_modules <name of the Dashboard> <certificate> <what to add> [what is there already ...]: what a person keeps
# in the modules (setup-lab-modules.mjs), on a device that was given the certificate.
lab_modules() {
  docker run --rm --init --network host --user 1000:1000 --label "${EKKLESIA_CI_LABEL}=${lab_project}" \
    --add-host "$1:$(lab_find "$1")" --env "NODE_EXTRA_CA_CERTS=$2" --env "LAB_OWNER_PASSWORD=${lab_owner_password}" \
    --volume "${lab_repository}:${lab_repository}:ro" --volume "$lab/devices:/devices:ro" \
    "$lab_browser" node "${lab_repository}/scripts/lib/setup-lab-modules.mjs" "https://$1" "${@:3}"
}

# lab_wait <minutes> <what for> <command ...>: until it is so. While somebody is at a phone beside this
# (`person`, the process of the function that calls it), only as long as they go on.
lab_wait() {
  local end=$((SECONDS + $1 * 60 * lab_patience)) what="$2" lab_said=""
  shift 2
  until "$@"; do
    ((SECONDS < end)) || lab_fail "this didn't happen: ${what}${lab_said:+ (${lab_said})}"
    [[ -z "${person-}" ]] || kill -0 "$person" 2>/dev/null || lab_fail "nobody goes on, so this won't happen: ${what}"
    sleep "${lab_pause:-5}"
  done
}

# lab_reach <server> <step of the installer>: returns as soon as setup is there. Some steps take a second or
# two, so the server itself looks, five times a second.
lab_at_step() {
  lab_run "$1" "for _ in \$(seq 100); do grep -q '^step=$2' /var/lib/ekklesia-setup/state && exit; sleep 0.2; done; exit 1" \
    </dev/null 2>/dev/null
}
lab_reach() { lab_pause=0 lab_wait 25 "$1 at $2" lab_at_step "$1" "$2"; }

# lab_blackout <server> <step>: its power fails in that step, and comes back.
lab_blackout() {
  lab_reach "$1" "$2"
  sleep "$((RANDOM % 6))"
  lab_power_off "$1"
  sleep 5
  lab_power_on "$1"
}

# lab_updates <server> <step>: it updates itself in that step, as Ubuntu does soon after a first start, and
# restarts every service that uses what was replaced. What setup is doing goes on.
lab_updates() {
  local which='systemctl show --property InvocationID --value ekklesia-setup-work.service' before
  lab_reach "$1" "$2"
  lab_say "An update: $1"
  before="$(lab_run "$1" "$which" </dev/null)"
  lab_run "$1" 'DEBIAN_FRONTEND=noninteractive apt-get --option DPkg::Lock::Timeout=600 install --yes --reinstall libc6' \
    </dev/null >"${lab_evidence}/$1-update.log" 2>&1 || lab_fail "$1 couldn't update itself."
  [[ -n "$before" && "$(lab_run "$1" "$which" </dev/null)" == "$before" ]] ||
    lab_fail "an update restarted what setup was doing on $1."
}

# shellcheck source=/dev/null
[[ -z "${LAB_LOCAL:-}" ]] || source "$LAB_LOCAL"
