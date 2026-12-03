#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Host tests of files/usr/sbin/dsa-bootlog and its two init hooks. POSIX sh
# and coreutils only: no root, no hardware, no SFP, no flash. Every path the
# worker touches is redirected into a scratch directory through its env
# overrides (CONFIG_DIR, OVERLAY_DIR, MOUNTS, TRIAL_INIT, SAFE_FLAG, PROC,
# SYSNET, PON_LOG, TRIAL_BIN, VLAN_BIN, OUT, MAX). The worker runs under
# env -i with a stub PATH that supplies dmesg, ip, uci, ps and logread.
#
# Usage: sh test-dsa-bootlog.sh [worker [early-hook [late-hook]]]
# Scratch: under $TMPDIR (default /tmp); removed on exit.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
WORKER=${1:-$HERE/../files/usr/sbin/dsa-bootlog}
INIT_EARLY=${2:-$HERE/../files/etc/init.d/dsa-bootlog}
INIT_LATE=${3:-$HERE/../files/etc/init.d/dsa-bootlog-late}
T=$(mktemp -d "${TMPDIR:-/tmp}/dsa-bootlog-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT INT TERM

checks=0
failures=0
D=
RC=

# check DESCRIPTION COMMAND...: pass when COMMAND succeeds.
check() {
	_desc=$1
	shift
	checks=$((checks + 1))
	if "$@" >/dev/null 2>&1; then
		echo "  ok    $_desc"
	else
		failures=$((failures + 1))
		echo "  FAIL  $_desc"
	fi
}

# has FILE TEXT: FILE contains TEXT as a fixed string.
has() {
	grep -qF -- "$2" "$1" 2>/dev/null
}

# lacks FILE TEXT: FILE does not contain TEXT (a missing FILE lacks it too).
lacks() {
	! grep -qF -- "$2" "$1" 2>/dev/null
}

# before FILE A B: the first line with A comes before the first line with B.
before() {
	_a=$(grep -nF -- "$2" "$1" 2>/dev/null | head -n 1 | cut -d: -f1)
	_b=$(grep -nF -- "$3" "$1" 2>/dev/null | head -n 1 | cut -d: -f1)
	[ -n "$_a" ] && [ -n "$_b" ] && [ "$_a" -lt "$_b" ]
}

# size_of FILE: byte count.
size_of() {
	wc -c <"$1" | tr -d ' '
}

# mkexe PATH BODY: an executable sh stub.
mkexe() {
	printf '#!/bin/sh\n%s\n' "$2" >"$1"
	chmod 755 "$1"
}

# fixture NAME: a fresh DSA world. /var/config is mounted at $D/cfg, the
# /overlay fallback is $D/ovl, the trial init exists (DSA rootfs), safe mode is
# off, and the stubs answer the late-section tools.
fixture() {
	D=$T/$1
	rm -rf "$D"
	mkdir -p "$D/cfg" "$D/ovl" "$D/proc" "$D/sysnet/eth0" \
		"$D/sysnet/br0/brif/eth1" "$D/stubs" "$D/bin"
	printf '/dev/mtdblock3 %s jffs2 rw,relatime 0 0\n' "$D/cfg" >"$D/mounts"
	: >"$D/trial-init"
	printf 'console=ttyS0 root=31:7 quiet\n' >"$D/proc/cmdline"
	printf 'mtd0: 00040000 00001000 "boot"\nmtd3: 0003c000 00001000 "config"\n' >"$D/proc/mtd"
	printf '200.00 0.00\n' >"$D/proc/uptime"
	printf 'PON LINE MARK\n' >"$D/pon.log"
	printf '3\n' >"$D/cfg/dsa-boot-count"
	mkexe "$D/stubs/dmesg" 'echo "DMESG STUB"'
	mkexe "$D/stubs/ip" 'echo "IP STUB $*"'
	mkexe "$D/stubs/uci" 'echo "UCI STUB $*"'
	mkexe "$D/stubs/ps" 'echo "PS STUB"'
	mkexe "$D/stubs/logread" 'echo "SYSLOG STUB"'
	mkexe "$D/bin/dsa-trial" 'echo "TRIAL STUB $*"'
	mkexe "$D/bin/dsa-vlan-mode" 'echo "VLAN STUB $*"'
}

# run_bl MODE [VAR=VALUE...]: run the worker in a clean environment with the
# fixture paths. Extra VAR=VALUE arguments override the defaults. Sets RC.
run_bl() {
	_mode=$1
	shift
	env -i PATH="$D/stubs:/usr/bin:/bin" \
		CONFIG_DIR="$D/cfg" OVERLAY_DIR="$D/ovl" MOUNTS="$D/mounts" \
		TRIAL_INIT="$D/trial-init" SAFE_FLAG="$D/safe-mode" \
		PROC="$D/proc" SYSNET="$D/sysnet" PON_LOG="$D/pon.log" \
		TRIAL_BIN="$D/bin/dsa-trial" VLAN_BIN="$D/bin/dsa-vlan-mode" \
		"$@" sh "$WORKER" "$_mode" >"$D/run.out" 2>&1
	RC=$?
}

no_bashisms() {
	! grep -Eq -e '\[\[' -e '^[[:space:]]*local ' -e 'function ' -e '<<<' "$WORKER"
}

no_flash() {
	! grep -hv '^[[:space:]]*#' "$WORKER" |
		grep -Eq '/dev/mtd|mtdblock|flash_eraseall|mkfs[.]jffs2|(^|[^A-Za-z_./-])(dd|flash)[[:space:]]'
}

echo "syntax and packaging"
check "worker parses (sh -n)" sh -n "$WORKER"
check "early hook parses (sh -n)" sh -n "$INIT_EARLY"
check "late hook parses (sh -n)" sh -n "$INIT_LATE"
check "worker is executable" [ -x "$WORKER" ]
check "early hook is executable" [ -x "$INIT_EARLY" ]
check "late hook is executable" [ -x "$INIT_LATE" ]
check "early hook is START=20" has "$INIT_EARLY" "START=20"
check "late hook is START=93" has "$INIT_LATE" "START=93"
check "early hook boot() returns 0 without the worker" \
	sh -c ". '$INIT_EARLY' && boot"
check "late hook boot() returns 0 without the worker" \
	sh -c ". '$INIT_LATE' && boot"
check "worker uses no bash-only syntax" no_bashisms
check "worker names no flash tool or mtd device" no_flash

echo "usage"
fixture usage
run_bl bogus
check "unknown mode exits 2" [ "$RC" -eq 2 ]
check "unknown mode writes nothing" [ ! -e "$D/cfg/dsa-boot.log" ]

echo "guard: odi-oss fallback (no trial init)"
fixture odi
rm -f "$D/trial-init"
run_bl early
check "early: exit 0" [ "$RC" -eq 0 ]
check "early: nothing written to /var/config" [ ! -e "$D/cfg/dsa-boot.log" ]
check "early: nothing written to /overlay" [ ! -e "$D/ovl/dsa-boot.log" ]
run_bl late
check "late: exit 0" [ "$RC" -eq 0 ]
check "late: nothing written anywhere" sh -c \
	"[ ! -e '$D/cfg/dsa-boot.log' ] && [ ! -e '$D/ovl/dsa-boot.log' ]"

echo "guard: safe mode"
fixture safe
: >"$D/safe-mode"
run_bl early
check "early: exit 0" [ "$RC" -eq 0 ]
check "early: nothing written" [ ! -e "$D/cfg/dsa-boot.log" ]
run_bl late
check "late: exit 0" [ "$RC" -eq 0 ]
check "late: nothing written" [ ! -e "$D/cfg/dsa-boot.log" ]

echo "DSA early"
fixture early
L=$D/cfg/dsa-boot.log
run_bl early
check "early: exit 0" [ "$RC" -eq 0 ]
check "early: log is on /var/config" [ -s "$L" ]
check "early: /overlay copy not made when /var/config is usable" [ ! -e "$D/ovl/dsa-boot.log" ]
check "early: header line" has "$L" "===== early "
check "early: uptime line" has "$L" "uptime: 200.00 0.00"
check "early: cmdline section" has "$L" "--- cmdline ---"
check "early: cmdline text" has "$L" "console=ttyS0 root=31:7 quiet"
check "early: mtd section" has "$L" "--- mtd ---"
check "early: mtd text" has "$L" 'mtd3: 0003c000'
check "early: netdevs section" has "$L" "--- netdevs ---"
check "early: dmesg section" has "$L" "--- dmesg ---"
check "early: dmesg output" has "$L" "DMESG STUB"
check "early: no late-only sections" lacks "$L" "--- trial ---"

echo "DSA late"
fixture late
L=$D/cfg/dsa-boot.log
run_bl late
check "late: exit 0" [ "$RC" -eq 0 ]
check "late: header line" has "$L" "===== late "
check "late: dmesg section" has "$L" "--- dmesg ---"
check "late: syslog section" has "$L" "--- syslog tail ---"
check "late: syslog output" has "$L" "SYSLOG STUB"
check "late: links section" has "$L" "--- links ---"
check "late: links output" has "$L" "IP STUB -o link"
check "late: addrs section" has "$L" "--- addrs ---"
check "late: addrs output" has "$L" "IP STUB -4 -o addr"
check "late: br0 section" has "$L" "--- br0 ---"
check "late: br0 brif listing" has "$L" "eth1"
check "late: network section" has "$L" "--- network ---"
check "late: network output" has "$L" "UCI STUB -q show network.br0"
check "late: trial section" has "$L" "--- trial ---"
check "late: trial output" has "$L" "TRIAL STUB status"
check "late: vlan section" has "$L" "--- vlan ---"
check "late: vlan output" has "$L" "VLAN STUB --check"
check "late: pon-boot section" has "$L" "--- pon-boot ---"
check "late: pon-boot tail" has "$L" "PON LINE MARK"
check "late: boot-count section" has "$L" "--- boot-count ---"
check "late: boot count value" has "$L" "3"
check "late: processes section" has "$L" "--- processes ---"
check "late: ps output" has "$L" "PS STUB"

echo "early then late share one file"
fixture both
L=$D/cfg/dsa-boot.log
run_bl early
run_bl late
check "both: early header present" has "$L" "===== early "
check "both: late header present" has "$L" "===== late "
check "both: early section comes first" before "$L" "===== early " "===== late "

echo "fallback to /overlay"
fixture fallback
run_bl early MOUNTS="$D/none"
check "unmounted /var/config: exit 0" [ "$RC" -eq 0 ]
check "unmounted /var/config: log goes to /overlay" [ -s "$D/ovl/dsa-boot.log" ]
check "unmounted /var/config: nothing on /var/config" [ ! -e "$D/cfg/dsa-boot.log" ]

fixture fallback-missing
rm -rf "$D/cfg"
run_bl early
check "missing /var/config dir: exit 0" [ "$RC" -eq 0 ]
check "missing /var/config dir: log goes to /overlay" [ -s "$D/ovl/dsa-boot.log" ]

echo "config mount recorded as /tmp/config (the /var symlink)"
fixture symlink
mkdir -p "$D/tmp/config" "$D/var"
ln -s "$D/tmp/config" "$D/var/config"
printf '/dev/mtdblock3 %s jffs2 rw,relatime 0 0\n' "$D/tmp/config" >"$D/mounts"
run_bl early CONFIG_DIR="$D/var/config"
check "symlinked /var/config: exit 0" [ "$RC" -eq 0 ]
check "symlinked /var/config: log written to the mount target" \
	[ -s "$D/tmp/config/dsa-boot.log" ]
check "symlinked /var/config: no /overlay fallback" [ ! -e "$D/ovl/dsa-boot.log" ]

fixture nowhere
run_bl early MOUNTS="$D/none" OVERLAY_DIR="$D/absent"
check "no writable target: exit 0" [ "$RC" -eq 0 ]
check "no writable target: nothing written" sh -c \
	"[ ! -e '$D/cfg/dsa-boot.log' ] && [ ! -e '$D/ovl/dsa-boot.log' ]"

fixture explicit-out
run_bl early OUT="$D/custom.log"
check "explicit OUT: written to the given path" [ -s "$D/custom.log" ]
check "explicit OUT: /var/config untouched" [ ! -e "$D/cfg/dsa-boot.log" ]

echo "cap"
fixture cap
L=$D/cfg/dsa-boot.log
{
	printf 'HEAD-MARKER\n'
	head -c 102400 /dev/zero | tr '\0' 'x'
	printf '\nOLD-TAIL\n'
} >"$L"
run_bl early
check "cap: exit 0" [ "$RC" -eq 0 ]
check "cap: file is at most 32768 bytes" [ "$(size_of "$L")" -le 32768 ]
check "cap: file is not empty" [ "$(size_of "$L")" -gt 0 ]
check "cap: oldest content dropped" lacks "$L" "HEAD-MARKER"
check "cap: newest section kept" has "$L" "===== early "
check "cap: no leftover .tmp file" [ ! -e "$L.tmp" ]

fixture cap-max
L=$D/cfg/dsa-boot.log
head -c 20000 /dev/zero | tr '\0' 'y' >"$L"
run_bl late MAX=4096
check "cap MAX=4096: file is at most 4096 bytes" [ "$(size_of "$L")" -le 4096 ]
check "cap MAX=4096: newest section kept" has "$L" "===== late "

echo
echo "checks: $checks  failures: $failures"
[ "$failures" -eq 0 ]
