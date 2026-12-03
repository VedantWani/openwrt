#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Host tests of files/usr/sbin/dsa-trial and files/usr/sbin/dsa-wdt. POSIX sh
# and coreutils only: no root, no hardware, no SFP, no flash. Every path the
# scripts touch is redirected into a scratch directory: the config store, the
# run dir, a fake nv, the fake bridge and PON, a regular file in place of
# /dev/watchdog, and a fake /proc/uptime and /proc/cmdline.
#
# Usage: sh test-dsa-trial.sh [dsa-trial [dsa-wdt]]
# Scratch: under $TMPDIR (default /tmp); removed on exit.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
TRIAL_SH=${1:-$HERE/../files/usr/sbin/dsa-trial}
WDT_SH=${2:-$HERE/../files/usr/sbin/dsa-wdt}
T=$(mktemp -d "${TMPDIR:-/tmp}/dsa-trial-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT INT TERM

checks=0
failures=0
D=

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

# fixture NAME: a fresh world. Running slot 1, committed slot 1, management
# up, no PON device, uptime 200 s. The fake nv keeps one file per key under
# $D/env and logs every call to $D/nv.log.
fixture() {
	D=$T/$1
	rm -rf "$D"
	mkdir -p "$D/cfg" "$D/run" "$D/net/br0" "$D/dev" "$D/env" "$D/bin" "$D/stubs" "$D/wdt"
	printf 'console=ttyS0 root=31:7 quiet\n' > "$D/cmdline"
	printf 'mtd0: 00040000 00001000 "boot"\nmtd4: 0014c000 00001000 "k0"\nmtd5: 00274000 00001000 "r0"\nmtd6: 0014c000 00001000 "k1"\nmtd7: 00274000 00001000 "r1"\n' > "$D/mtd"
	printf '200.00 0.00\n' > "$D/uptime"
	echo 1 > "$D/env/sw_commit"
	echo 2 > "$D/env/sw_tryactive"
	echo 1 > "$D/env/sw_active"
	echo up > "$D/net/br0/operstate"
	mgmt_up
	echo 'GPON_SN=TESTSN' > "$D/cfg/identity"
	: > "$D/nv.log"
	: > "$D/watchdog"
	: > "$D/kmsg"
	echo inactive > "$D/wdt/state"
	cat > "$D/bin/nv" <<EOF
#!/bin/sh
# Fake nv: getenv/setenv over \$D/env, every call logged.
D='$D'
echo "\$*" >> "\$D/nv.log"
case \$1 in
getenv)
	if [ \$# -ge 2 ]; then
		[ -f "\$D/env/\$2" ] && echo "\$2=\$(cat "\$D/env/\$2")"
	else
		for f in "\$D"/env/*; do
			[ -f "\$f" ] && echo "\$(basename "\$f")=\$(cat "\$f")"
		done
	fi
	exit 0
	;;
setenv)
	[ -f "\$D/FAIL" ] && exit 1
	echo "\$3" > "\$D/env/\$2"
	exit 0
	;;
*)
	exit 2
	;;
esac
EOF
	chmod +x "$D/bin/nv"
	# Make the other stubs present so the no-write test can see them called.
	for s in dd mtd flash_eraseall flash mkfs.jffs2; do
		printf '#!/bin/sh\necho "%s $*" >> "%s/stub.log"\nexit 1\n' "$s" "$D" > "$D/stubs/$s"
		chmod +x "$D/stubs/$s"
	done
}

# mgmt_up / mgmt_down: the bridge state and the address the fake ip prints.
mgmt_up() {
	echo up > "$D/net/br0/operstate"
	printf '2: br0    inet 192.168.200.4/24 brd 192.168.200.255 scope global br0\n' > "$D/net/br0/addr"
}
mgmt_down() {
	: > "$D/net/br0/addr"
}

# set_running N: the slot U-Boot booted. The command line carries the mtd
# partition index (5 for r0, 7 for r1 on the stock 2C2 split).
set_running() {
	case $1 in 0) _n=5 ;; 1) _n=7 ;; *) _n=$1 ;; esac
	printf 'console=ttyS0 root=31:%s quiet\n' "$_n" > "$D/cmdline"
}

set_uptime() {
	printf '%s.00 0.00\n' "$1" > "$D/uptime"
}

# ds ARGS: dsa-trial with the fixture environment. Background spawns are off
# (NO_SPAWN) and the sleeps are no-ops; the path to fake nv is the fixture's.
ds() {
	(
		CMDLINE=$D/cmdline MTD=$D/mtd UPTIME=$D/uptime NV=$D/bin/nv \
		CONFIG_DIR=$D/cfg RUN_DIR=$D/run \
		TRIAL=$D/cfg/dsa-trial GOOD=$D/cfg/dsa-good COUNTER=$D/cfg/dsa-boot-count \
		SAFE_FLAG=$D/run/safe-mode KMSG=$D/kmsg \
		NET_DIR=$D/net MGMT_IF=br0 MGMT_ADDR=192.168.200.4 \
		ADDR_CMD="cat $D/net/br0/addr" \
		PON_DEV=$D/dev/pon0omci0 PON_OFF_FLAG=$D/cfg/openwrt-pon.off \
		PON_STATE_CMD="cat $D/pon_state" \
		WDT_SYS=$D/wdt DSA_WDT=$WDT_SH \
		NO_SPAWN=1 SLEEP=true BOOT_OK_S=60 SAFE_BOOTS=5 DEADLINE_S=300 \
		GOOD_WAIT_S=3 WATCH_STEP_S=1 \
		sh "$TRIAL_SH" "$@"
	)
}

# dw ARGS: dsa-wdt with the fixture environment.
dw() {
	(
		UPTIME=$D/uptime TRIAL=$D/cfg/dsa-trial ARMED=$D/run/dsa-wdt.armed \
		WDT_DEV=$D/watchdog KMSG=$D/kmsg DEADLINE_S=300 KICK_S=5 SLEEP=true \
		sh "$WDT_SH" "$@"
	)
}

# snapshot: every file in the fixture with its checksum, except the logs
# that the fake nv and the events append to.
snapshot() {
	find "$D" -type f ! -name nv.log ! -name kmsg -exec md5sum {} \; | sort
}

echo "syntax"
check "dsa-trial parses" sh -n "$TRIAL_SH"
check "dsa-wdt parses" sh -n "$WDT_SH"

echo "first boot"
fixture first
check "first boot exits 0" ds boot
check "first boot: counter is 1" grep -qx 1 "$D/cfg/dsa-boot-count"
check "first boot: no safe mode" [ ! -f "$D/run/safe-mode" ]
check "first boot: no confirmed marker yet" [ ! -f "$D/cfg/dsa-good" ]

echo "five short boots -> safe mode"
fixture short
i=1
while [ "$i" -le 5 ]; do
	ds boot >/dev/null 2>&1
	i=$((i + 1))
done
check "five short boots: counter is 5" grep -qx 5 "$D/cfg/dsa-boot-count"
check "five short boots: boot 5 is not safe" [ ! -f "$D/run/safe-mode" ]
ds boot >/dev/null 2>&1
check "sixth boot is safe mode" grep -qx 'cause=short_boots' "$D/run/safe-mode"
check "safe mode record says login=stored" grep -qx 'login=stored' "$D/run/safe-mode"
check "safe mode clears the counter" [ ! -f "$D/cfg/dsa-boot-count" ]
check "safe mode keeps identity" grep -qx 'GPON_SN=TESTSN' "$D/cfg/identity"
check "safe mode writes no nv key" [ ! -s "$D/nv.log" ]
ds status > "$T/safe-status.out" 2>&1
check "safe mode: status reports safe_mode=1" grep -qx 'safe_mode=1' "$T/safe-status.out"

echo "confirmed boot"
fixture confirm
ds boot >/dev/null 2>&1
mgmt_down
ds confirm >/dev/null 2>&1
rc=$?
check "confirm refused with management down" [ "$rc" -ne 0 ]
check "refused confirm writes no marker" [ ! -f "$D/cfg/dsa-good" ]
check "refused confirm keeps the counter" grep -qx 1 "$D/cfg/dsa-boot-count"
mgmt_up
ds confirm >/dev/null 2>&1
check "confirm passes with management up" ds confirm
check "confirm writes the confirmed-good marker" [ -f "$D/cfg/dsa-good" ]
check "confirm clears the counter after BOOT_OK_S" [ ! -f "$D/cfg/dsa-boot-count" ]

fixture pon
ds boot >/dev/null 2>&1
echo 'PON device present' > "$D/dev/pon0omci0"
rm -f "$D/pon_state"
ds confirm >/dev/null 2>&1
check "PON present, state unreadable: not confirmed" [ ! -f "$D/cfg/dsa-good" ]
printf '{"state": "O2"}\n' > "$D/pon_state"
ds confirm >/dev/null 2>&1
check "PON in O2: not confirmed" [ ! -f "$D/cfg/dsa-good" ]
printf '{"state": "O5"}\n' > "$D/pon_state"
ds confirm >/dev/null 2>&1
check "PON in O5: confirmed" [ -f "$D/cfg/dsa-good" ]

fixture watch
ds boot >/dev/null 2>&1
ds watch >/dev/null 2>&1
check "watch clears the counter once confirmed" [ ! -f "$D/cfg/dsa-boot-count" ]
check "watch wrote the marker" [ -f "$D/cfg/dsa-good" ]
fixture watch2
ds boot >/dev/null 2>&1
mgmt_down
ds watch >/dev/null 2>&1
check "watch with no management keeps the counter" grep -qx 1 "$D/cfg/dsa-boot-count"
check "watch with no management writes no marker" [ ! -f "$D/cfg/dsa-good" ]

echo "trial: arm, boot, confirm, release"
fixture trial
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
check "arm 0 succeeds" ds status
check "arm wrote the trial record for slot 0" grep -qx 'slot=0 commit=1 armed_uptime=200' "$D/cfg/dsa-trial"
check "arm set sw_tryactive=0" grep -qx 0 "$D/env/sw_tryactive"
ds arm 0 >/dev/null 2>&1
check "second arm refused (already armed)" [ "$(ds arm 0 >/dev/null 2>&1; echo $?)" -ne 0 ]
check "arm of the running slot refused" [ "$(ds arm 1 >/dev/null 2>&1; echo $?)" -ne 0 ]
# U-Boot boots slot 0 once and clears sw_tryactive to 2 before it does.
set_running 0
echo 2 > "$D/env/sw_tryactive"
ds boot >/dev/null 2>&1
check "trial boot: pending, not stale" grep -q 'trial_pending' "$D/kmsg"
check "trial boot: record kept" [ -f "$D/cfg/dsa-trial" ]
dw step > "$D/wdt.out" 2>/dev/null
check "dsa-wdt kicks while the trial is pending" grep -qx kicked "$D/wdt.out"
check "the kick reached the device" [ -s "$D/watchdog" ]
mgmt_down
ds confirm >/dev/null 2>&1
check "trial not confirmed with management down" [ -f "$D/cfg/dsa-trial" ]
check "no marker for an unconfirmed trial" [ ! -f "$D/cfg/dsa-good" ]
mgmt_up
ds confirm >/dev/null 2>&1
check "trial confirmed with management up" [ -f "$D/cfg/dsa-good" ]
check "confirm removed the trial record" [ ! -f "$D/cfg/dsa-trial" ]
check "marker names the trial slot" grep -q '^slot=0 ' "$D/cfg/dsa-good"
dw step > "$D/wdt.out" 2>/dev/null
check "dsa-wdt releases after confirm" grep -qx released "$D/wdt.out"
check "release writes the magic close V" grep -q V "$D/watchdog"
check "release removes the armed marker" [ ! -f "$D/run/dsa-wdt.armed" ]

echo "trial: no false confirm"
fixture slotmismatch
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
ds confirm > "$T/mismatch.out" 2>&1
check "confirm refused: trial armed for 0, still on 1" [ -f "$D/cfg/dsa-trial" ]
check "refusal names the slot mismatch" grep -q "trial slot '0', running slot '1'" "$T/mismatch.out"
check "no marker when the trial slot is not running" [ ! -f "$D/cfg/dsa-good" ]

fixture unreadable
ds boot >/dev/null 2>&1
printf 'garbage\n' > "$D/cfg/dsa-trial"
ds confirm > "$T/unreadable.out" 2>&1
check "unreadable record: not confirmed" [ ! -f "$D/cfg/dsa-good" ]
check "unreadable record: refusal says unreadable" grep -q "trial slot 'unreadable'" "$T/unreadable.out"

fixture mgmtmsg
ds boot >/dev/null 2>&1
mgmt_down
ds confirm > "$T/mgmt.out" 2>&1
check "management down: refusal names the address" grep -q 'is not up on br0' "$T/mgmt.out"

echo "trial: expiry"
fixture expire
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
set_running 0
echo 2 > "$D/env/sw_tryactive"
ds boot >/dev/null 2>&1
dw step >/dev/null 2>&1
before=$(wc -c < "$D/watchdog")
set_uptime 600
dw step > "$D/wdt.out" 2>/dev/null
check "past the deadline: expired, not kicked" grep -qx expired "$D/wdt.out"
check "past the deadline: nothing written to the device" [ "$(wc -c < "$D/watchdog")" -eq "$before" ]
check "expiry keeps the trial record for the next boot" [ -f "$D/cfg/dsa-trial" ]

echo "trial: stale record after a reset to the committed slot"
fixture stale
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
set_running 1
echo 2 > "$D/env/sw_tryactive"
ds boot >/dev/null 2>&1
check "stale record removed at boot" [ ! -f "$D/cfg/dsa-trial" ]
check "stale record is logged" grep -q 'trial_stale' "$D/kmsg"

echo "revert"
fixture revert
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
set_running 0
echo 2 > "$D/env/sw_tryactive"
ds boot >/dev/null 2>&1
dw step >/dev/null 2>&1
ds revert > "$D/revert.out" 2>&1
check "revert exits 0" ds revert
check "revert removed the trial record" [ ! -f "$D/cfg/dsa-trial" ]
check "revert left sw_tryactive at 2" grep -qx 2 "$D/env/sw_tryactive"
check "revert says reboot to return to the committed slot" grep -q 'reboot to return to slot 1' "$D/revert.out"
dw step > "$D/wdt.out" 2>/dev/null
check "revert releases the watchdog" grep -qx released "$D/wdt.out"
fixture revert_idle
ds boot >/dev/null 2>&1
ds revert >/dev/null 2>&1
check "revert with nothing armed exits 0" ds revert
check "revert with nothing armed writes no nv key" sh -c "! grep -q '^setenv' '$D/nv.log'"

echo "status is read-only"
fixture status
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
before=$(snapshot)
setenv_before=$(grep -c '^setenv' "$D/nv.log")
ds status > "$T/status.out" 2>&1
after=$(snapshot)
setenv_after=$(grep -c '^setenv' "$D/nv.log")
check "status exits 0" ds status
check "status changes no file" [ "$before" = "$after" ]
check "status made no nv setenv" [ "$setenv_before" = "$setenv_after" ]
check "status reports the running slot" grep -qx 'running=1' "$T/status.out"
check "status reports the commit slot" grep -qx 'sw_commit=1' "$T/status.out"
check "status reports the trial" grep -q '^trial=armed slot=0$' "$T/status.out"

echo "missing tools"
fixture nonv
ds boot >/dev/null 2>&1
rm -f "$D/bin/nv"
ds status > "$T/nonv-status.out" 2>&1
check "status with nv missing exits 0" ds status
check "status says nv=missing" grep -qx 'nv=missing' "$T/nonv-status.out"
ds arm 0 > "$D/arm.out" 2>&1
check "arm refuses with nv missing" [ "$(ds arm 0 >/dev/null 2>&1; echo $?)" -ne 0 ]
check "arm with nv missing says so" grep -q 'nv is missing' "$D/arm.out"
check "arm with nv missing leaves no record" [ ! -f "$D/cfg/dsa-trial" ]
ds boot >/dev/null 2>&1
check "boot with nv missing still counts" grep -qx 2 "$D/cfg/dsa-boot-count"
ds revert >/dev/null 2>&1
check "revert with nv missing exits 1 (cannot clear tryactive)" [ "$(ds revert >/dev/null 2>&1; echo $?)" -eq 1 ]

fixture noconfig
rm -rf "$D/cfg"
ds boot >/dev/null 2>&1
check "boot with no config store exits 0" ds boot
check "no config store: safe mode for this boot" grep -qx 'cause=config' "$D/run/safe-mode"

fixture nowdt
mkdir -p "$D/cfg"
printf 'slot=0 commit=1 armed_uptime=200\n' > "$D/cfg/dsa-trial"
WDT_DEV_OVERRIDE=$D/nodir/watchdog
(
	UPTIME=$D/uptime TRIAL=$D/cfg/dsa-trial ARMED=$D/run/dsa-wdt.armed \
	WDT_DEV=$WDT_DEV_OVERRIDE KMSG=$D/kmsg DEADLINE_S=300 KICK_S=5 SLEEP=true \
	sh "$WDT_SH" step > "$D/wdt.out" 2>/dev/null
	echo $? > "$D/wdt.rc"
)
check "dsa-wdt with an unwritable device: failed" grep -qx failed "$D/wdt.out"
check "dsa-wdt with an unwritable device exits 1" grep -qx 1 "$D/wdt.rc"

fixture wdtidle
dw step > "$D/wdt.out" 2>/dev/null
check "dsa-wdt with no trial is idle" grep -qx idle "$D/wdt.out"
check "dsa-wdt with no trial never opens the device" [ ! -s "$D/watchdog" ]

echo "no-write guarantee"
fixture nowrite
PATH="$D/stubs:$PATH"
export PATH
ds boot >/dev/null 2>&1
ds boot >/dev/null 2>&1
ds arm 0 >/dev/null 2>&1
set_running 0
echo 2 > "$D/env/sw_tryactive"
ds boot >/dev/null 2>&1
dw step >/dev/null 2>&1
ds confirm >/dev/null 2>&1
dw step >/dev/null 2>&1
ds status >/dev/null 2>&1
ds boot >/dev/null 2>&1
ds revert >/dev/null 2>&1
PATH=${PATH#"$D/stubs:"}
export PATH
check "no flash, dd or mtd tool was called" [ ! -s "$D/stub.log" ]
check "every nv call is a getenv or setenv of sw_tryactive" sh -c "! grep -Evq '^getenv |^setenv sw_tryactive [012]\$' '$D/nv.log'"
check "the scripts name no flash tool or mtd node in code" sh -c \
	"! grep -hv '^[[:space:]]*#' '$TRIAL_SH' '$WDT_SH' | grep -Eq '(^|[^A-Za-z_./-])(dd|mtd|flash_eraseall|flash|mkfs[.]jffs2)([[:space:]]|\$)|/dev/mtd|mtdblock'"

echo
echo "checks: $checks  failures: $failures"
[ "$failures" -eq 0 ]
