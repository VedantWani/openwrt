#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Host tests for the luci-app-odi-dsa producers (dsa-status, dsa-firmware,
# dsa-diag). No root, no hardware, no ubus daemon: `pon`, `ubus`, `bridge`
# and `onu-update` are shell fixtures, and the /proc, /sys trees are files under
# a mktemp -d tree. python3 -I checks the JSON (tests/check.py).
#
#   sh tests/run-tests.sh
#
# dsa-firmware needs an image under /tmp (its rule), so the test makes one
# there and removes it.

set -u

HERE=$(cd "$(dirname "$0")" && pwd)
PKG=$HERE/..
STATUS=${DSA_STATUS:-$PKG/files/usr/sbin/dsa-status}
FIRMWARE=${DSA_FIRMWARE:-$PKG/files/usr/sbin/dsa-firmware}
DIAG=${DSA_DIAG:-$PKG/files/usr/sbin/dsa-diag}

T=$(mktemp -d "${TMPDIR:-/tmp}/luci-odi-dsa-test.XXXXXX") || exit 1
IMG=/tmp/luci-odi-dsa-test-$$.tar
trap 'rm -rf "$T" "$IMG"' EXIT INT TERM

PASS=0
FAIL=0

ok() { PASS=$((PASS + 1)); echo "ok   - $*"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL - $*"; }

# expect NAME CMD...: CMD must exit 0
expect() {
	name=$1
	shift
	if "$@"; then ok "$name"; else bad "$name"; fi
}

# expect_fail NAME CMD...: CMD must exit nonzero
expect_fail() {
	name=$1
	shift
	if "$@"; then bad "$name"; else ok "$name"; fi
}

# check FILE PATH=JSON ...: the JSON assertions of tests/check.py
check() {
	python3 -I "$HERE/check.py" "$@"
}

# make_fixture DIR: a fake board: pon, ubus, bridge, hwmon, net, proc
make_fixture() {
	d=$1
	mkdir -p "$d/bin" "$d/proc" "$d/net/br0/statistics" "$d/net/sfp/statistics" \
		"$d/net/pon0/statistics" "$d/hwmon/hwmon0" "$d/hwmon/hwmon1"

	cat >"$d/bin/pon" <<'EOF'
#!/bin/sh
cat "$FIX/pon.txt"
EOF
	cat >"$d/bin/ubus" <<'EOF'
#!/bin/sh
# ubus call omcid METHOD
[ "$1" = call ] && [ "$2" = omcid ] || exit 1
[ -f "$FIX/omcid.down" ] && exit 1
case $3 in
status) cat "$FIX/omcid-status.json" ;;
rules)  cat "$FIX/omcid-rules.json" ;;
*) exit 1 ;;
esac
EOF
	cat >"$d/bin/bridge" <<'EOF'
#!/bin/sh
[ "$1 $2" = "fdb show" ] || exit 1
cat "$FIX/fdb.txt"
EOF
	chmod +x "$d/bin/pon" "$d/bin/ubus" "$d/bin/bridge"

	# One GPON device, O5, and the line after it with the alarms and the counts
	cat >"$d/pon.txt" <<'EOF'
pon0  GPON  O5 operation for 123 s  ONU-ID 5  Alloc-ID 1024  OMCC 1  EqD 1234 bits
   alarms none  GEM ports up to 8  T-CONTs up to 8  queues each 8  power level 1  serial number set (-s shows it)
EOF
	cat >"$d/omcid-status.json" <<'EOF'
{
	"instances": 4,
	"frames": {
		"handled": 120,
		"rejected": 2,
		"answered": 118
	}
}
EOF
	cat >"$d/omcid-rules.json" <<'EOF'
{
	"rules": [
		{
			"fibre": 1,
			"action": "tag",
			"auto": false
		},
		{
			"fibre": 2,
			"action": "move",
			"host": 0,
			"auto": true
		}
	],
	"untagged": {
		"pvid": 1,
		"stick": false,
		"leads": 100,
		"service": 100,
		"host": 0,
		"bridged": true,
		"clash": false
	}
}
EOF
	cat >"$d/fdb.txt" <<'EOF'
00:11:22:33:44:55 dev sfp vlan 100 master br0 permanent
aa:bb:cc:dd:ee:ff dev pon0 vlan 100 master br0 static
EOF

	# gn25l95 optics: power1 is TX and power2 is RX, by their label files
	echo rtl9602c >"$d/hwmon/hwmon0/name"
	echo gn25l95 >"$d/hwmon/hwmon1/name"
	echo 44050 >"$d/hwmon/hwmon1/temp1_input"
	echo 3217 >"$d/hwmon/hwmon1/in0_input"
	echo 7 >"$d/hwmon/hwmon1/curr1_input"
	echo 1686 >"$d/hwmon/hwmon1/power1_input"
	echo TX_power >"$d/hwmon/hwmon1/power1_label"
	echo 10 >"$d/hwmon/hwmon1/power2_input"
	echo RX_power >"$d/hwmon/hwmon1/power2_label"

	printf 'cpu  100 0 100 800 0 0 0 0 0 0\n' >"$d/proc/stat"
	printf 'MemTotal: 60000 kB\nMemFree: 20000 kB\nMemAvailable: 30000 kB\n' >"$d/proc/meminfo"
	echo '100.00 0.00' >"$d/proc/uptime"
	echo 1000 >"$d/net/br0/statistics/rx_bytes"
	echo 2000 >"$d/net/br0/statistics/tx_bytes"
	echo 500 >"$d/net/sfp/statistics/rx_bytes"
	echo 600 >"$d/net/sfp/statistics/tx_bytes"
	echo 1 >"$d/net/sfp/carrier"
	echo 3000 >"$d/net/pon0/statistics/rx_bytes"
	echo 4000 >"$d/net/pon0/statistics/tx_bytes"

	# The second sample, taken one second later: br0 rx moved by 1000 bytes,
	# the CPU spent 50 of 150 jiffies busy
	cat >"$d/advance.sh" <<EOF
#!/bin/sh
echo '101.00 0.00' >"$d/proc/uptime"
echo 2000 >"$d/net/br0/statistics/rx_bytes"
echo 3000 >"$d/net/pon0/statistics/rx_bytes"
echo 'cpu  150 0 150 850 0 0 0 0 0 0' >"$d/proc/stat"
EOF
	chmod +x "$d/advance.sh"
}

# run_status DIR SUBCOMMAND OUT: dsa-status against the fixture DIR
run_status() {
	d=$1
	FIX=$d PON_CMD="$d/bin/pon" UBUS="$d/bin/ubus" BRIDGE="$d/bin/bridge" \
	HWMON_ROOT="$d/hwmon" NET_DIR="$d/net" PROC_STAT="$d/proc/stat" \
	PROC_MEMINFO="$d/proc/meminfo" PROC_UPTIME="$d/proc/uptime" \
	FLASH="$d/no-flash" SLEEP_CMD="sh $d/advance.sh" \
		sh "$STATUS" "$2" >"$3" 2>"$3.err"
}

# --- dsa-status: summary ----------------------------------------------------

A=$T/a
make_fixture "$A"
run_status "$A" summary "$T/summary.json"
expect "summary: exits 0 and prints valid JSON" check "$T/summary.json" gpon.status_present=true

expect "summary: GPON state, ONU-ID, alloc, time in state" check "$T/summary.json" \
	gpon.o_state=5 gpon.onu_id='"5"' gpon.alloc_ids='"1024"' gpon.in_state_s=123 \
	gpon.state='"O5 operation"' gpon.alarms='"none"' gpon.pon_mode='"GPON"' \
	gpon.pon_down_mbps=2488 gpon.pon_up_mbps=1244 gpon.serial=null gpon.sn=null

expect "summary: OMCI registration and frame counters from omcid status" check "$T/summary.json" \
	omci.registered='"yes"' omci.frames_delivered='"118"' omci.cmd_requests='"120"' \
	omci.rejected='"2"' omci.instances=4 omci.dropped_unregistered=null omci.mib_sync=null

expect "summary: provision counts from pon, services from omcid rules" check "$T/summary.json" \
	provision.tconts=8 provision.gem_ports=8 provision.services=2 provision.rows=null \
	provision_text='"tconts=8 gem_ports=8 services=2"'

expect "summary: optics from gn25l95 (labels, units, dBm)" check "$T/summary.json" \
	gpon.optics.temp_c=44.05 gpon.optics.volt_v=3.217 gpon.optics.bias_ma=7 \
	gpon.optics.tx_dbm=2.27 gpon.optics.rx_dbm=-20.0 gpon.optics.vendor_name=null

expect "summary: sys busy and memory from two samples" check "$T/summary.json" \
	sys.cpu_busy_pct=66.7 sys.mem_total_kib=60000 sys.mem_avail_kib=30000 sys.sample_s=1.0

expect "summary: net keyed by DSA interfaces, rate from counters" check "$T/summary.json" \
	net.br0.rx_bps=8000 net.br0.rx_bytes=2000 net.sfp.rx_bytes=500

expect "summary: traffic.pon from pon0 netdev, pct left null" check "$T/summary.json" \
	traffic.pon.in_octets=3000 traffic.pon.out_octets=4000 traffic.pon.in_bps=0 \
	traffic.pon.in_pct=null traffic.flows='[]'

expect "summary: vlan line and services rules from omcid" check "$T/summary.json" \
	vlan='"pvid=1 stick=0 bridged=1 clash=0"' \
	services='"rule fibre=1 action=tag host= auto=0\nrule fibre=2 action=move host=0 auto=1"'

expect "summary: host link from the carrier file, lane null without flash" check "$T/summary.json" \
	host.link=1 host.lane_setting=null

# Missing PON: still valid JSON, the PON fields are null
B=$T/b
make_fixture "$B"
: >"$B/pon.txt"
run_status "$B" summary "$T/nopon.json"
expect "summary: no pon output gives nulls and status_present=false" check "$T/nopon.json" \
	gpon.status_present=false gpon.o_state=null gpon.onu_id=null gpon.in_state_s=null \
	gpon.pon_mode='"unknown"' gpon.pon_down_mbps=null omci.registered=null provision.tconts=null

# omcid down: every omcid-derived field is null; the rest still prints
C=$T/c
make_fixture "$C"
touch "$C/omcid.down"
run_status "$C" summary "$T/down.json"
expect "summary: omcid down gives null omci and service fields" check "$T/down.json" \
	omci.frames_delivered=null omci.instances=null omci.rejected=null \
	provision.services=null gpon.status_present=true
expect "summary: omcid down, vlan line is null" check "$T/down.json" vlan=null

# --- dsa-status: topology, l2, arguments --------------------------------------

run_status "$A" topology "$T/topo.json"
expect "topology: empty lines, valid JSON (not on DSA yet)" check "$T/topo.json" lines='[]'

run_status "$A" l2 "$T/l2.json"
expect "l2: bridge fdb rows, ports mapped to odi numbers" check "$T/l2.json" \
	count=2 rows.0.mac='"00:11:22:33:44:55"' rows.0.port=0 rows.0.vid=100 \
	rows.0.state='"permanent"' rows.1.port=2 rows.1.state='"static"'

expect_fail "unknown subcommand exits nonzero" sh "$STATUS" bogus
expect_fail "summary with an extra argument exits nonzero" sh "$STATUS" summary extra

# --- dsa-firmware -------------------------------------------------------------

F=$T/fw
mkdir -p "$F/bin"
cat >"$F/bin/onu-update" <<EOF
#!/bin/sh
echo "\$*" >>"$F/update.log"
case \$1 in
status) cat "$F/update-status.txt" ;;
check|write|try|commit|return) [ -f "$F/update.fail" ] && exit 1; exit 0 ;;
*) exit 2 ;;
esac
EOF
chmod +x "$F/bin/onu-update"
cat >"$F/update-status.txt" <<'EOF'
RUNNING=0
COMMITTED=0
NEXT=0
BANK0_STATE=valid
BANK0_VERSION=V1.0-220414
BANK1_STATE=valid
BANK1_VERSION=V1.0-230101
EOF

fw() {
	ONU_UPDATE="$F/bin/onu-update" sh "$FIRMWARE" "$@"
}

fw status >"$T/fw-status.json" 2>/dev/null
expect "firmware status: slots, trial flags and versions from onu-update" check "$T/fw-status.json" \
	ok=true running=0 committed=0 tryactive=2 next=0 inactive=1 trial=false can_commit=false \
	versions.0='"V1.0-220414"' versions.1='"V1.0-230101"'

echo "test image" >"$IMG"
: >"$F/update.log"
fw flash "$IMG" >"$T/fw-flash.json" 2>/dev/null
expect "firmware flash: exit 0 on success" check "$T/fw-flash.json" ok=true bank=1 trial=true
# The log starts with the status call that flash makes to find the running bank
expect "firmware flash: status, then check, write inactive bank 1, try 1, in that order" sh -c \
	"[ \"\$(sed -n 1p '$F/update.log')\" = status ] && [ \"\$(sed -n 2p '$F/update.log')\" = \"check $IMG\" ] && [ \"\$(sed -n 3p '$F/update.log')\" = \"write $IMG 1\" ] && [ \"\$(sed -n 4p '$F/update.log')\" = 'try 1' ]"

fw flash /etc/passwd >"$T/fw-bad.json" 2>/dev/null
expect_fail "firmware flash: refuses a path outside /tmp/*.tar" fw flash /etc/passwd
expect "firmware flash: refusal is a JSON failure object" check "$T/fw-bad.json" ok=false

touch "$F/update.fail"
fw flash "$IMG" >"$T/fw-fail.json" 2>/dev/null
expect "firmware flash: onu-update failure gives ok=false" check "$T/fw-fail.json" ok=false
expect_fail "firmware flash: onu-update failure exits nonzero" fw flash "$IMG"
rm -f "$F/update.fail"

# --- dsa-diag -------------------------------------------------------------------

G=$T/diag
mkdir -p "$G/var/config"
make_fixture "$G"
cp "$F/bin/onu-update" "$G/bin/onu-update"
cp "$F/update-status.txt" "$G/update-status.txt"
echo 'GPON_PLOAM_PASSWD=secret' >"$G/var/config/odi.conf"
echo '{"phone_secrets":"x"}' >"$G/omcid-secrets.json"

DIAG_OUT="$G/odi-diag.tar.gz" \
DSA_STATUS="$STATUS" DSA_FIRMWARE="$FIRMWARE" ONU_UPDATE="$G/bin/onu-update" \
FIX=$G PON_CMD="$G/bin/pon" UBUS="$G/bin/ubus" \
HWMON_ROOT="$G/hwmon" NET_DIR="$G/net" PROC_STAT="$G/proc/stat" \
PROC_MEMINFO="$G/proc/meminfo" PROC_UPTIME="$G/proc/uptime" \
FLASH="$G/no-flash" SLEEP_CMD="sh $G/advance.sh" PROC_RELEASE="$G/no-release" \
	sh "$DIAG" bundle >"$G/path.txt" 2>"$G/err.txt"
expect "diag bundle: exit 0" [ $? -eq 0 ]
expect "diag bundle: prints the bundle path" grep -qx "$G/odi-diag.tar.gz" "$G/path.txt"
tar -tzf "$G/odi-diag.tar.gz" >"$G/list.txt" 2>/dev/null
expect "diag bundle: contains the status summary" grep -q 'summary.json' "$G/list.txt"
expect "diag bundle: contains the firmware status" grep -q 'firmware.json' "$G/list.txt"
expect_fail "diag bundle: no odi store in the archive" grep -q 'odi.conf\|lastgood' "$G/list.txt"
expect_fail "diag bundle: no phone secrets in the archive" grep -q 'secrets' "$G/list.txt"

echo
echo "passed $PASS, failed $FAIL"
[ "$FAIL" -eq 0 ]
