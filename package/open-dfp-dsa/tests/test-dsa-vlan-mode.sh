#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Host test for files/usr/sbin/dsa-vlan-mode. No root, no hardware.
#
# ip and bridge are PATH shims: they record every write in $FAKE_DIR/log and
# keep the VLAN state in $FAKE_DIR/vlan and the vlan_filtering flag in
# $FAKE_DIR/filt. flash and odi-settings are shims over $FAKE_DIR/store.
# Each case gets its own directory under a mktemp -d tree.
#
#   sh tests/test-dsa-vlan-mode.sh
#   SCRIPT=/path/to/dsa-vlan-mode sh tests/test-dsa-vlan-mode.sh

set -u

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=${SCRIPT:-$HERE/../files/usr/sbin/dsa-vlan-mode}
T=$(mktemp -d "${TMPDIR:-/tmp}/dsa-vlan-mode-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT INT TERM

PASS=0
FAIL=0

ok() {
	PASS=$((PASS + 1))
	echo "ok   - $*"
}

bad() {
	FAIL=$((FAIL + 1))
	echo "FAIL - $*"
}

# expect NAME CONDITION...: pass when the condition succeeds.
expect() {
	_name=$1
	shift
	if "$@"; then
		ok "$_name"
	else
		bad "$_name"
	fi
}

# ---- shims -----------------------------------------------------------------

mkdir -p "$T/bin"

cat > "$T/bin/bridge" <<'EOF'
#!/bin/sh
# fake bridge: vlan show / vlan add / vlan del over $FAKE_DIR/vlan
D=$FAKE_DIR
[ -f "$D/vlan" ] || : > "$D/vlan"
case "$1 $2" in
"vlan show")
	awk -v d="$4" '$1 == d' "$D/vlan"
	exit 0
	;;
esac
echo "bridge $*" >> "$D/log"
case "bridge $*" in
${FAKE_FAIL:-@none@}*)
	echo "RTNETLINK answers: Invalid argument" >&2
	exit 2
	;;
esac
case "$1 $2" in
"vlan add")
	dev=$4
	vid=$6
	shift 6
	pv=""
	un=""
	for w; do
		case "$w" in
		pvid) pv=PVID ;;
		untagged) un="Egress Untagged" ;;
		esac
	done
	awk -v d="$dev" -v v="$vid" '!($1 == d && $2 == v)' "$D/vlan" > "$D/vlan.n"
	echo "$dev $vid $pv $un" | sed 's/ *$//' >> "$D/vlan.n"
	mv "$D/vlan.n" "$D/vlan"
	;;
"vlan del")
	dev=$4
	vid=$6
	if ! awk -v d="$dev" -v v="$vid" 'BEGIN { f = 0 } $1 == d && $2 == v { f = 1 } END { exit !f }' "$D/vlan"; then
		echo "RTNETLINK answers: No such file or directory" >&2
		exit 2
	fi
	awk -v d="$dev" -v v="$vid" '!($1 == d && $2 == v)' "$D/vlan" > "$D/vlan.n"
	mv "$D/vlan.n" "$D/vlan"
	;;
*)
	echo "fake bridge: unhandled: $*" >&2
	exit 2
	;;
esac
exit 0
EOF

cat > "$T/bin/ip" <<'EOF'
#!/bin/sh
# fake ip: "-d link show BR" prints the bridge line; link set commands are
# recorded, and "type bridge vlan_filtering N" updates $FAKE_DIR/filt.
D=$FAKE_DIR
case "$*" in
"-d link show "*)
	echo "5: br0: <BROADCAST,MULTICAST,UP> mtu 1500"
	echo "    bridge forward_delay 1500 vlan_filtering $(cat "$D/filt") vlan_protocol 802.1Q"
	exit 0
	;;
esac
echo "ip $*" >> "$D/log"
case "ip $*" in
${FAKE_FAIL:-@none@}*)
	echo "RTNETLINK answers: Invalid argument" >&2
	exit 2
	;;
esac
case "$*" in
"link set br0 type bridge vlan_filtering "*)
	echo "${*##* }" > "$D/filt"
	;;
esac
exit 0
EOF

cat > "$T/bin/flash" <<'EOF'
#!/bin/sh
# fake /etc/scripts/flash: get KEY only
[ "$1" = get ] || exit 2
awk -F= -v k="$2" '
	$1 == k { sub(/^[^=]*=/, ""); print k "=" $0; f = 1; exit }
	END { exit !f }' "$FAKE_DIR/store"
EOF

cat > "$T/bin/odi-settings" <<'EOF'
#!/bin/sh
# fake odi-settings: get prints one JSON object
[ "$1" = get ] || exit 2
awk -F= 'BEGIN { printf "{" }
	{ printf "%s\"%s\":\"%s\"", (n++ ? "," : ""), $1, substr($0, index($0, "=") + 1) }
	END { print "}" }' "$FAKE_DIR/store"
EOF

chmod +x "$T/bin/bridge" "$T/bin/ip" "$T/bin/flash" "$T/bin/odi-settings"
PATH="$T/bin:$PATH"
export PATH

# ---- cases -----------------------------------------------------------------

# newcase NAME: a fresh state with the default store (Manual, stick tags,
# VID 100), no VLAN entries, filtering off, and a gem0 and a pon netdev.
newcase() {
	C="$T/$1"
	mkdir -p "$C/sys/gem0" "$C/sys/pon"
	cat > "$C/store" <<'STORE'
VLAN_CFG_TYPE=1
VLAN_MANU_MODE=1
VLAN_MANU_TAG_VID=100
VLAN_MANU_TAG_PRI=0
STORE
	echo 0 > "$C/filt"
	: > "$C/vlan"
	: > "$C/log"
	export FAKE_DIR="$C"
	export FAKE_FAIL=""
	export SYSNET="$C/sys"
	export FLASH="$T/bin/flash"
	export ODI_SETTINGS="$T/bin/odi-settings"
	export IP=ip BRIDGE=bridge
	export LOG="$C/script.log"
	export HOST_PORT=sfp BR=br0 BOUNCE_LINK=0
}

# runsc ARGS...: run the script; output in $C/out, exit status in RC.
runsc() {
	sh "$SCRIPT" "$@" > "$C/out" 2>&1
	RC=$?
}

# set_store KEY VALUE: replace KEY in the case's store.
set_store() {
	awk -F= -v k="$1" -v v="$2" 'BEGIN { OFS = "=" } $1 == k { $2 = v; print; next } { print }' \
		"$C/store" > "$C/store.n" && mv "$C/store.n" "$C/store"
}

log_is() {
	[ "$(cat "$C/log")" = "$1" ]
}

MODE1_LOG='bridge vlan add dev br0 vid 100 self untagged
bridge vlan add dev sfp vid 100 pvid untagged
bridge vlan add dev gem0 vid 100
ip link set br0 type bridge vlan_filtering 1'

# A1: mode 1 from a clean bridge, then a second run is a no-op.
newcase a1
runsc --apply
expect "A1 mode 1 apply exits 0" [ "$RC" -eq 0 ]
expect "A1 mode 1 command sequence (entries, then filtering; pon untouched)" log_is "$MODE1_LOG"
expect "A1 the pon netdev is never a bridge target" [ "$(grep -c ' pon ' "$C/log")" -eq 0 ]
before=$(cat "$C/log")
runsc --apply
expect "A1 second apply exits 0" [ "$RC" -eq 0 ]
expect "A1 second apply writes nothing (idempotent)" [ "$(cat "$C/log")" = "$before" ]
expect "A1 second apply reports nothing to do" grep -q "nothing to do" "$C/out"

# A2: --check passes after apply and fails on a clean bridge.
runsc --check
expect "A2 --check exits 0 after apply" [ "$RC" -eq 0 ]
newcase a2
runsc --check
expect "A2 --check exits 1 on a clean bridge" [ "$RC" -eq 1 ]

# A3: the service VID comes from the store, not from 100.
newcase a3
set_store VLAN_MANU_TAG_VID 200
runsc --apply
expect "A3 VID 200 from the store is used" grep -q "vid 200" "$C/log"
expect "A3 VID 100 is not hardcoded" [ "$(grep -c 'vid 100' "$C/log")" -eq 0 ]

# A4: mode 0 after mode 1 removes the entries, filtering off first.
newcase a4
runsc --apply
set_store VLAN_MANU_MODE 0
runsc --apply
expect "A4 mode 0 apply exits 0" [ "$RC" -eq 0 ]
expect "A4 mode 0 command sequence (filtering off first, then entries)" log_is "$MODE1_LOG
ip link set br0 type bridge vlan_filtering 0
bridge vlan del dev sfp vid 100
bridge vlan del dev gem0 vid 100
bridge vlan del dev br0 vid 100 self"
runsc --check
expect "A4 --check passes in mode 0" [ "$RC" -eq 0 ]

# A5: VLAN_CFG_TYPE != 1 (OLT provisioned) does nothing.
newcase a5
set_store VLAN_CFG_TYPE 0
cp "$C/vlan" "$C/vlan.before"
runsc --apply
expect "A5 OLT-provisioned exits 0" [ "$RC" -eq 0 ]
expect "A5 OLT-provisioned writes nothing" [ ! -s "$C/log" ]
expect "A5 OLT-provisioned leaves the VLAN table alone" cmp -s "$C/vlan" "$C/vlan.before"
expect "A5 OLT-provisioned says so" grep -q "left alone" "$C/out"

# A6: --dry-run prints the commands and changes nothing.
newcase a6
cp "$C/vlan" "$C/vlan.before"
cp "$C/filt" "$C/filt.before"
runsc --dry-run
expect "A6 dry-run exits 0" [ "$RC" -eq 0 ]
expect "A6 dry-run runs no write" [ ! -s "$C/log" ]
expect "A6 dry-run leaves the VLAN table alone" cmp -s "$C/vlan" "$C/vlan.before"
expect "A6 dry-run leaves filtering alone" cmp -s "$C/filt" "$C/filt.before"
expect "A6 dry-run prints the host PVID command" grep -q "bridge vlan add dev sfp vid 100 pvid untagged" "$C/out"
expect "A6 dry-run prints the filtering command last" grep -q "vlan_filtering 1" "$C/out"

# A7: a failed bridge command is reported, and filtering is not turned on.
newcase a7
export FAKE_FAIL="bridge vlan add dev gem0"
runsc --apply
export FAKE_FAIL=""
expect "A7 failed bridge command exits 1" [ "$RC" -eq 1 ]
expect "A7 failure is reported" grep -q "command failed: bridge vlan add dev gem0" "$C/out"
expect "A7 filtering is not enabled after a failure" [ "$(cat "$C/filt")" = 0 ]
expect "A7 the failure is written to the log" grep -q "command failed" "$C/script.log"

# A8: flash absent: the value comes from odi-settings get.
newcase a8
set_store VLAN_MANU_TAG_VID 300
export FLASH="$C/no-such-flash"
runsc --apply
expect "A8 odi-settings fallback exits 0" [ "$RC" -eq 0 ]
expect "A8 odi-settings fallback supplies VID 300" grep -q "vid 300" "$C/log"

# A9: HOST_PORT overrides the default host port.
newcase a9
export HOST_PORT=eth9
runsc --apply
expect "A9 HOST_PORT=eth9 is used for the PVID" grep -q "bridge vlan add dev eth9 vid 100 pvid untagged" "$C/log"
expect "A9 sfp is not touched when overridden" [ "$(grep -c ' sfp ' "$C/log")" -eq 0 ]

# A10: BOUNCE_LINK=1 takes br0 down around the filtering change.
newcase a10
export BOUNCE_LINK=1
runsc --apply
expect "A10 bounce order: down, filtering, up" log_is "bridge vlan add dev br0 vid 100 self untagged
bridge vlan add dev sfp vid 100 pvid untagged
bridge vlan add dev gem0 vid 100
ip link set br0 down
ip link set br0 type bridge vlan_filtering 1
ip link set br0 up"

# A11: a gem interface that is not a gem* name is refused.
newcase a11
runsc --apply pon
expect "A11 refusing a non-gem interface exits 2" [ "$RC" -eq 2 ]
expect "A11 refusing a non-gem interface writes nothing" [ ! -s "$C/log" ]

# A12: store values that cannot be used are refused, nothing changed.
newcase a12
set_store VLAN_MANU_MODE 7
runsc --apply
expect "A12 bad VLAN_MANU_MODE exits 2" [ "$RC" -eq 2 ]
expect "A12 bad VLAN_MANU_MODE writes nothing" [ ! -s "$C/log" ]
newcase a13
set_store VLAN_MANU_TAG_VID 5000
runsc --apply
expect "A13 VID outside 1-4094 exits 2" [ "$RC" -eq 2 ]
expect "A13 VID outside 1-4094 writes nothing" [ ! -s "$C/log" ]

# A14: a br0.VID upper is a mismatch, and the adapter never makes one.
newcase a14
runsc --apply
mkdir -p "$C/sys/br0.100"
runsc --check
expect "A14 --check fails when br0.100 exists" [ "$RC" -eq 1 ]
expect "A14 the mismatch names the upper" grep -q "br0.100 exists" "$C/out"

# A15: usage.
newcase a15
runsc --bogus
expect "A15 unknown option exits 2" [ "$RC" -eq 2 ]

# A16: across every case, the adapter never created a VLAN upper.
upper=$(cat "$T"/*/log | grep -c 'br0\.\|type vlan')
expect "A16 no br0.<vid> upper and no 8021q link was ever created" [ "$upper" -eq 0 ]

echo
echo "passed: $PASS  failed: $FAIL"
[ "$FAIL" -eq 0 ]
