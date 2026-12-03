#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# Host tests of files/usr/sbin/dsa-serial. POSIX sh and coreutils only: no
# root, no hardware, no SFP. Each case builds a fake odi store in a scratch
# directory, runs the script with the store and the output file pointed there,
# and compares the identity file byte for byte (cmp) with the expected lines.
#
# Usage: sh test-dsa-serial.sh [path/to/dsa-serial]
# Scratch: under $TMPDIR (default /tmp); removed on exit.
set -u

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=${1:-$HERE/../files/usr/sbin/dsa-serial}
T=$(mktemp -d "${TMPDIR:-/tmp}/dsa-serial-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT INT TERM

checks=0
failures=0

pass() {
	checks=$((checks + 1))
}

fail() {
	checks=$((checks + 1))
	failures=$((failures + 1))
	echo "  FAIL: $*"
}

# xml FILE NAME VALUE: append one entry as the factory store writes it.
xml() {
	printf '<V Name="%s" Value="%s"/>\n' "$2" "$3" >>"$1"
}

# full_store DIR: the store of a complete identity, with distractors that must
# not match (GPON_SNX; ONU_VENDOR_IDX). The values are test values only.
full_store() {
	mkdir -p "$1/store"
	printf 'ONU_VENDOR_IDX=WRNG\nONU_VENDOR_ID=ABCD\nONU_HW_VERSION=10.0\n' >"$1/store/odi.conf"
	: >"$1/store/lastgood_hs.xml"
	xml "$1/store/lastgood_hs.xml" GPON_SNX WRONG
	xml "$1/store/lastgood_hs.xml" GPON_SN TSTA0A0B0C0D
	xml "$1/store/lastgood_hs.xml" GPON_ONU_MODEL AOT-TEST
	xml "$1/store/lastgood_hs.xml" LOID_PASSWD_OLD pwold
	: >"$1/store/lastgood.xml"
	xml "$1/store/lastgood.xml" OMCC_VER 128
	xml "$1/store/lastgood.xml" OMCI_VENDOR_PRODUCT_CODE 15
	xml "$1/store/lastgood.xml" OMCI_SW_VER1 V9.9.9-TEST
	xml "$1/store/lastgood.xml" OMCI_SW_VER2 V8.8.8-TEST
	xml "$1/store/lastgood.xml" LOID user1
	xml "$1/store/lastgood.xml" LOID_OLD user1
	xml "$1/store/lastgood.xml" LOID_PASSWD pw1
	xml "$1/store/lastgood.xml" GPON_PLOAM_PASSWD PLOAMSECRET
	: >"$1/gate"
}

# replace_in FILE OLD NEW: replace the whole line OLD with NEW in FILE.
replace_in() {
	awk -v old="$2" -v new="$3" '$0 == old { print new; next } { print }' "$1" >"$1.tmp" &&
		mv "$1.tmp" "$1"
}

# full_expected FILE: the identity of full_store, in the order the file has.
full_expected() {
	cat >"$1" <<'EOF'
vendor_id=ABCD
serial=TSTA0A0B0C0D
version=10.0
equipment_id=AOT-TEST
omcc_version=128
vendor_product_code=15
sw_version0=V9.9.9-TEST
sw_version1=V8.8.8-TEST
loid=user1
loid_password=pw1
EOF
}

# run CASE [VAR=VALUE...]: run the script on CASE's directory, which holds the
# fake store (CASE/store), the switch (CASE/gate) and the output (CASE/out/identity).
# Sets RC. The log is in CASE/err.
run() {
	C=$T/$1
	shift
	mkdir -p "$C"
	rm -rf "$C/out"
	RC=0
	env -i PATH="$PATH" \
		DSA_SERIAL_STORE="$C/store" \
		DSA_SERIAL_OUT="$C/out/identity" \
		DSA_SERIAL_ONU_OUT="$C/out/onu-identity" \
		DSA_SERIAL_GATE="$C/gate" \
		DSA_SERIAL_PONID="$C/no-ponid" \
		DSA_SERIAL_SOURCE=shell \
		DSA_SERIAL_SKIP="$C/skip" \
		"$@" sh "$SCRIPT" >"$C/stdout" 2>"$C/err" || RC=$?
}

# expect_file CASE LABEL EXPECTED: the identity file must equal EXPECTED.
expect_file() {
	if [ ! -f "$T/$1/out/identity" ]; then
		fail "$2: no identity file written (exit $RC)"
		return
	fi
	if cmp -s "$T/$1/out/identity" "$3"; then
		pass
	else
		fail "$2: identity file differs from expected:"
		diff "$3" "$T/$1/out/identity" | sed 's/^/    /'
	fi
}

# expect_onu CASE LABEL PATTERN: the full identity file exists, is mode 0600
# and contains PATTERN (or, with '!', does not contain it).
expect_onu() {
	if [ ! -f "$T/$1/out/onu-identity" ]; then
		fail "$2: no full identity file written (exit $RC)"
		return
	fi
	if [ "$(find "$T/$1/out/onu-identity" -prune -perm 600 -print)" = "$T/$1/out/onu-identity" ]; then
		pass
	else
		fail "$2: full identity file is not mode 0600"
	fi
	case $3 in
	!)
		pass # nothing to match; the caller uses expect_onu_not
		;;
	*)
		if grep -q "$3" "$T/$1/out/onu-identity"; then
			pass
		else
			fail "$2: full identity file lacks $3"
		fi
		;;
	esac
}

# expect_absent CASE LABEL: no identity file, and exit 0.
expect_absent() {
	if [ -e "$T/$1/out/identity" ]; then
		fail "$2: identity file must not be written"
	else
		pass
	fi
	if [ "$RC" -eq 0 ]; then
		pass
	else
		fail "$2: exit status $RC, want 0"
	fi
}

# expect_log CASE LABEL PATTERN: the log must match the basic regular expression.
expect_log() {
	if grep -q -- "$3" "$T/$1/err"; then
		pass
	else
		fail "$2: log does not match '$3'"
	fi
}

# expect_no_secret CASE LABEL: the log must carry no value, only key names.
expect_no_secret() {
	if grep -E -q 'ABCD|TSTA0A|PLOAMSECRET|pw1|pwold|AOT-TEST' "$T/$1/err"; then
		fail "$2: a value reached the log"
	else
		pass
	fi
}

echo "dsa-serial tests: script $SCRIPT"

# 1. Full identity, byte for byte. PLOAM and the distractors stay out.
full_store "$T/full"
full_expected "$T/full.expected"
run full
if [ "$RC" -eq 0 ]; then pass; else fail "full: exit status $RC"; fi
expect_file full "full identity" "$T/full.expected"
if grep -E -q -i 'ploam|PLOAMSECRET|WRONG|WRNG' "$T/full/out/identity"; then
	fail "full: PLOAM or a distractor reached the identity file"
else
	pass
fi
expect_onu full "full: driver identity" 'ploam_password=PLOAMSECRET'
if grep -q '^serial=TSTA0A0B0C0D$' "$T/full/out/onu-identity" 2>/dev/null; then
	pass
else
	fail "full: full identity lacks the serial"
fi
if [ -e "$T/full/out/identity.new" ]; then
	fail "full: temporary file left behind"
else
	pass
fi
if [ -n "$(find "$T/full/out/identity" -prune -perm 640 -print)" ]; then
	pass
else
	fail "full: identity file is not mode 0640"
fi
expect_log full "full: log names the file" "wrote .*/out/identity"
expect_no_secret full "full: log carries no value"

# 2. vendor_id missing: no vendor line, and no serial prefix in its place.
full_store "$T/novendor"
replace_in "$T/novendor/store/odi.conf" "ONU_VENDOR_ID=ABCD" "ONU_VENDOR_IDX=WRNG"
grep -v '^vendor_id=' "$T/full.expected" >"$T/novendor.expected"
run novendor
expect_file novendor "missing vendor_id" "$T/novendor.expected"
expect_log novendor "missing vendor_id: logged" "vendor_id"

# 2b. vendor_id present but empty: the same as missing.
full_store "$T/emptyvendor"
replace_in "$T/emptyvendor/store/odi.conf" "ONU_VENDOR_ID=ABCD" "ONU_VENDOR_ID="
run emptyvendor
expect_file emptyvendor "empty vendor_id" "$T/novendor.expected"

# 3. vendor_id that is not exactly four printable ASCII: refused, not cut.
for bad in ABC ABCDE "A	CD" "ÄBCD"; do
	name=badvendor$(printf '%s' "$bad" | od -An -tx1 | tr -d ' \n')
	full_store "$T/$name"
	replace_in "$T/$name/store/odi.conf" "ONU_VENDOR_ID=ABCD" "ONU_VENDOR_ID=$bad"
	run "$name"
	expect_file "$name" "vendor_id of ${#bad} bytes ($name)" "$T/novendor.expected"
	expect_log "$name" "vendor_id of ${#bad} bytes: logged" "vendor_id"
done

# 4. Gate off: the gated keys are not written; the rest is.
full_store "$T/gateoff"
rm -f "$T/gateoff/gate"
grep -v -e '^vendor_id=' -e '^omcc_version=' -e '^vendor_product_code=' \
	-e '^sw_version0=' -e '^sw_version1=' "$T/full.expected" >"$T/gateoff.expected"
run gateoff
expect_file gateoff "gate off" "$T/gateoff.expected"
expect_log gateoff "gate off: logged" "identity switch"

# 5. LOID differs from LOID_OLD: LOID_OLD wins, and the password is LOID_PASSWD_OLD.
full_store "$T/loid"
replace_in "$T/loid/store/lastgood.xml" '<V Name="LOID" Value="user1"/>' '<V Name="LOID" Value="user2"/>'
replace_in "$T/loid/store/lastgood.xml" '<V Name="LOID_PASSWD" Value="pw1"/>' '<V Name="LOID_PASSWD" Value="pwnew"/>'
grep -v -e '^loid=' -e '^loid_password=' "$T/full.expected" >"$T/loid.expected"
printf 'loid=user1\nloid_password=pwold\n' >>"$T/loid.expected"
run loid
expect_file loid "LOID differs from LOID_OLD" "$T/loid.expected"

# 6. LOID_OLD absent with LOID set: the ponid rule gives an empty loid, which is
#    no line; the password differs from LOID_OLD (empty), so it is
#    LOID_PASSWD_OLD. To confirm against the odi rule at cfgstore.c:1433.
full_store "$T/noold"
grep -v 'LOID_OLD' "$T/noold/store/lastgood.xml" >"$T/noold/store/x.tmp"
mv "$T/noold/store/x.tmp" "$T/noold/store/lastgood.xml"
grep -v -e '^loid=' -e '^loid_password=' "$T/full.expected" >"$T/noold.expected"
printf 'loid_password=pwold\n' >>"$T/noold.expected"
run noold
expect_file noold "LOID with no LOID_OLD" "$T/noold.expected"

# 7. A value of 128 bytes or more is absent, as the factory reader refuses it.
full_store "$T/long"
long=$(printf '%0128d' 0)
replace_in "$T/long/store/lastgood.xml" '<V Name="OMCI_SW_VER1" Value="V9.9.9-TEST"/>' \
	"<V Name=\"OMCI_SW_VER1\" Value=\"$long\"/>"
grep -v '^sw_version0=' "$T/full.expected" >"$T/long.expected"
run long
expect_file long "value of 128 bytes" "$T/long.expected"

# 8. Store not mounted (the directory is absent): exit 0, nothing written.
full_store "$T/nostore"
run nostore DSA_SERIAL_STORE="$T/nostore/nope"
expect_absent nostore "store absent"

# 9. Store present but empty: exit 0, nothing written.
mkdir -p "$T/emptystore/store"
run emptystore
expect_absent emptystore "store empty"

# 10. Skip flag: exit 0, nothing written.
full_store "$T/skip"
: >"$T/skip/skip"
run skip
expect_absent skip "skip flag"

# 11. Unknown source: refused with status 1, nothing written.
full_store "$T/badsource"
run badsource DSA_SERIAL_SOURCE=bogus
if [ "$RC" -eq 1 ] && [ ! -e "$T/badsource/out/identity" ]; then pass; else fail "unknown source: status $RC"; fi

# Stubs for the ponid cases. The patched writer has the marker ONU_VENDOR_ID in
# its binary; the stubs carry the marker in a comment.

# 12. Patched ponid: its lines are filtered; PLOAM, model, tm_option and the other
#     keys are dropped.
full_store "$T/ponid"
cat >"$T/ponid/ponid" <<'EOF'
#!/bin/sh
# Stub for the patched ponid (marker: ONU_VENDOR_ID).
cat <<LINES
vendor_id=ABCD
serial=TSTA0A0B0C0D
equipment_serial=HWSERIAL
version=10.0
equipment_id=AOT-TEST
model=AOT-TEST
ploam_format=1
ploam_password=PLOAMSECRET
tm_option=0
omcc_version=128
vendor_product_code=15
sw_version0=V9.9.9-TEST
sw_version1=V8.8.8-TEST
loid=user1
loid_password=pw1
LINES
EOF
chmod +x "$T/ponid/ponid"
run ponid DSA_SERIAL_SOURCE=auto DSA_SERIAL_PONID="$T/ponid/ponid"
expect_file ponid "patched ponid" "$T/full.expected"
if grep -E -q 'PLOAMSECRET|^model=|^tm_option=|^ploam' "$T/ponid/out/identity"; then
	fail "patched ponid: a forbidden key reached the identity file"
else
	pass
fi

# 13. Patched ponid that gives a bad vendor: no vendor line, and it is logged.
cat >"$T/ponid/ponid-bad" <<'EOF'
#!/bin/sh
# ONU_VENDOR_ID
printf 'vendor_id=ABC\nserial=TSTA0A0B0C0D\nversion=10.0\n'
EOF
chmod +x "$T/ponid/ponid-bad"
run ponidbad DSA_SERIAL_SOURCE=auto DSA_SERIAL_PONID="$T/ponid/ponid-bad"
printf 'serial=TSTA0A0B0C0D\nversion=10.0\n' >"$T/ponidbad.expected"
expect_file ponidbad "patched ponid, bad vendor" "$T/ponidbad.expected"
expect_log ponidbad "patched ponid, bad vendor: logged" "vendor_id"

# 14. Unpatched ponid (no marker) is not used in auto mode: it maps vendor_id to
#     PON_VENDOR_ID, so the store's values are what counts.
full_store "$T/unpatched"
cat >"$T/ponid/ponid-old" <<'EOF'
#!/bin/sh
printf 'vendor_id=WRNG\nserial=TSTA0A0B0C0D\nploam_password=PLOAMSECRET\n'
EOF
chmod +x "$T/ponid/ponid-old"
run unpatched DSA_SERIAL_SOURCE=auto DSA_SERIAL_PONID="$T/ponid/ponid-old"
expect_file unpatched "unpatched ponid ignored" "$T/full.expected"

# 15. SOURCE=ponid with the unpatched writer is refused.
run unpatched2 DSA_SERIAL_SOURCE=ponid DSA_SERIAL_PONID="$T/ponid/ponid-old"
if [ "$RC" -eq 1 ] && [ ! -e "$T/unpatched2/out/identity" ]; then pass; else fail "ponid forced, unpatched: status $RC"; fi

# 16. Patched ponid that prints nothing: auto mode reads the store instead.
full_store "$T/emptyponid"
cat >"$T/ponid/ponid-empty" <<'EOF'
#!/bin/sh
# ONU_VENDOR_ID
exit 1
EOF
chmod +x "$T/ponid/ponid-empty"
run emptyponid DSA_SERIAL_SOURCE=auto DSA_SERIAL_PONID="$T/ponid/ponid-empty"
expect_file emptyponid "patched ponid prints nothing" "$T/full.expected"

echo "dsa-serial tests: $checks checks, $failures failed"
[ "$failures" -eq 0 ]
