#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
#
# safe-mode.sh -- recovery boot after repeated short power cycles.
#
#     safe-mode.sh count      boot: count this boot; enter safe mode when the
#                            previous boots were short or ended in a watchdog
#                            reset
#     safe-mode.sh no-config  boot: /var/config is not writable; enter safe
#                            mode for this boot without a record
#     safe-mode.sh boot-ok    background: clear the short-boot counter after
#                            BOOT_OK_S seconds of uptime
#     safe-mode.sh status     key=value lines: this boot and the counters
#     safe-mode.sh ack        acknowledge the safe mode (removes the flag)
#     safe-mode.sh active     exit 0 when this boot is a safe-mode boot
#
# The trigger is five short **power/SFP boots** (three when HOST_AUTONEG=off
# or HOST_SERDES is 2500basex/hisgmii): plug the stick in, wait about 80 s,
# pull it, repeat; then leave it in. The next boot is the safe one. Unplugging
# only the fibre does not reboot the stick and does not count.
#
# The safe mode is not a factory reset. It preserves GPON_SN, the PLOAM
# password, the MAC, the OMCI identity and the service VLANs. It runs the
# host port in Fiber 1G with auto-negotiation (host-serdes.sh/host-autoneg.sh
# see the flag), skips the PON steps and omcid (odi-pon-boot sees the flag),
# and leaves the stored credentials in place. It ends on the next reboot or
# when acknowledged from the firmware page.
#
# The short-boot counter lives in /var/config (the jffs2 store), not in
# /etc/config: the latter is the UCI directory and must not gain a non-UCI
# file. Each write is a temp file and a rename.
set -u

PATH=${PATH:+$PATH:}/sbin:/usr/sbin:/bin:/usr/bin
export PATH

FLASH=${FLASH:-/etc/scripts/flash}
SELF=${SELF:-/etc/scripts/safe-mode.sh}
COUNTER=${COUNTER:-/var/config/boot-count}
WDTFILE=${WDTFILE:-/var/config/boot-wdt}
PREV=${PREV:-/proc/odi_ramlog_prev}
FLAG=${FLAG:-/var/run/safe-mode}
LOG=${LOG:-/var/log/odi-safe-mode.log}
KMSG=${KMSG:-/dev/kmsg}
UPTIME=${UPTIME:-/proc/uptime}
BOOT_OK_S=${BOOT_OK_S:-60}
SAFE_BOOTS=${SAFE_BOOTS:-5}
SAFE_BOOTS_AN_OFF=${SAFE_BOOTS_AN_OFF:-3}
WDT_BOOTS=${WDT_BOOTS:-3}

say() { echo "safe-mode: $*"; }

event() {
	name=$1
	shift
	printf '<5>safe-mode: event=%s %s\n' "$name" "$*" 2>/dev/null >> "$KMSG" || true
	say "event=$name $*"
}

uptime_s() { cut -d. -f1 "$UPTIME" 2>/dev/null; }

readnum() {
	sed -n '1s/^\([0-9][0-9]*\)$/\1/p' "$1" 2>/dev/null | head -n 1
}

write_file() {
	printf '%s\n' "$2" > "$1.new.$$" 2>/dev/null || { rm -f "$1.new.$$"; return 1; }
	mv "$1.new.$$" "$1" 2>/dev/null || { rm -f "$1.new.$$"; return 1; }
	return 0
}

key() {
	[ -x "$FLASH" ] || return 0
	timeout 5 "$FLASH" get "$1" 2>/dev/null </dev/null |
		sed -n "s/^$1=//p" | head -n 1
}

clear_key() {
	timeout 5 "$FLASH" set "$1" "" >/dev/null 2>&1 </dev/null || return 1
	[ -z "$(key "$1")" ]
}

prev_reason() {
	sed -n 's/^previous boot:.* reason=\([^ ]*\).*/\1/p' "$PREV" 2>/dev/null | head -n 1
}

# wdt_update REASON: increment the watchdog-reset counter, clear it on a
# clean stop, leave it on a power cycle. Prints the new value.
wdt_update() {
	w=$(readnum "$WDTFILE")
	w=${w:-0}
	case "$1" in
	wdt_*|panic|oops) w=$((w + 1)) ;;
	power|'') ;;
	*) w=0 ;;
	esac
	if [ "$w" -eq 0 ]; then
		rm -f "$WDTFILE"
	elif ! write_file "$WDTFILE" "$w"; then
		say "could not write $WDTFILE" >&2
	fi
	echo "$w"
}

write_flag() {
	cause=$1 boot=$2 short=$3 limit=$4 reason=$5
	mkdir -p "$(dirname "$FLAG")" 2>/dev/null || true
	if {
		echo "cause=$cause"
		echo "boot=$boot"
		echo "short_before=$short"
		echo "limit=$limit"
		echo "prev=${reason:-none}"
		echo "login=stored"
		echo "exit=held"
		echo "uptime=$(uptime_s)"
	} > "$FLAG.new.$$" 2>/dev/null && mv "$FLAG.new.$$" "$FLAG" 2>/dev/null; then
		return 0
	fi
	rm -f "$FLAG.new.$$"
	return 1
}

enter() {
	cause=$1 short=$2 limit=$3 boot=$4 reason=$5

	if [ "$cause" = short_boots ]; then
		[ "$(key HOST_AUTONEG)" != off ] || clear_key HOST_AUTONEG || true
		case "$(key HOST_SERDES)" in
		2500basex|hisgmii) clear_key HOST_SERDES || true ;;
		esac
		[ "$(key OMCI_UNI_LOCK)" != 1 ] || clear_key OMCI_UNI_LOCK || true
	fi

	rm -f "$COUNTER" "$WDTFILE"

	if ! write_flag "$cause" "$boot" "$short" "$limit" "$reason"; then
		say "could not write $FLAG; safe mode is not active" >&2
		return 1
	fi

	event safe_mode "cause=$cause boot=$boot short_before=$short limit=$limit login=stored prev=${reason:-none}; PON off, Fiber 1G, identity preserved"
	return 0
}

no_config() {
	if ! write_flag config 0 0 0 "$(prev_reason)"; then
		say "no writable $FLAG either; nothing to do" >&2
		return 1
	fi
	event safe_mode "cause=config boot=0 short_before=0 limit=0 login=stored; /var/config is not writable, PON off, Fiber 1G"
	return 0
}

boot_ok() {
	sleep "$BOOT_OK_S"
	rm -f "$COUNTER" "$WDTFILE"
	event boot_ok "uptime=$BOOT_OK_S; short-boot and watchdog counters cleared"
}

start_boot_ok() {
	if command -v start-stop-daemon >/dev/null 2>&1; then
		start-stop-daemon -S -b -x /bin/sh -- "$SELF" boot-ok >/dev/null 2>&1 && return 0
	fi
	if command -v setsid >/dev/null 2>&1; then
		setsid sh "$SELF" boot-ok </dev/null >>"$LOG" 2>&1 &
		return 0
	fi
	( sleep "$BOOT_OK_S"; rm -f "$COUNTER" "$WDTFILE" ) </dev/null >/dev/null 2>&1 &
	return 0
}

count() {
	dir=$(dirname "$COUNTER")
	if [ ! -d "$dir" ] || [ ! -w "$dir" ]; then
		no_config
		return $?
	fi

	n=$(readnum "$COUNTER")
	n=$(( ${n:-0} + 1 ))
	if ! write_file "$COUNTER" "$n"; then
		no_config
		return $?
	fi

	up=$(uptime_s)
	reason=$(prev_reason)
	wdt=$(wdt_update "$reason")
	an=$(key HOST_AUTONEG)
	hs=$(key HOST_SERDES)
	case "$hs" in 2500basex|hisgmii) ;; *) hs= ;; esac
	limit=$SAFE_BOOTS
	{ [ "$an" = off ] || [ -n "$hs" ]; } && limit=$SAFE_BOOTS_AN_OFF
	short=$((n - 1))

	event boot_count "boot=$n short_before=$short limit=$limit wdt_before=$wdt prev=${reason:-none} uptime=$up"

	if [ "$short" -ge "$limit" ]; then
		enter short_boots "$short" "$limit" "$n" "$reason"
		return $?
	fi

	if [ "$wdt" -ge "$WDT_BOOTS" ]; then
		enter watchdog "$short" "$limit" "$n" "$reason"
		return $?
	fi

	start_boot_ok
	return 0
}

status() {
	if [ -f "$FLAG" ]; then
		echo "safe_mode_boot=1"
		cat "$FLAG"
	else
		echo "safe_mode_boot=0"
	fi
	b=$(readnum "$COUNTER"); echo "boot_count=${b:-0}"
	w=$(readnum "$WDTFILE"); echo "wdt_count=${w:-0}"
}

ack() {
	if [ -f "$FLAG" ]; then
		rm -f "$FLAG"
		event safe_mode_ack "the safe-mode flag was acknowledged"
	fi
	return 0
}

active() {
	[ -f "$FLAG" ]
}

case "${1:-}" in
count)
	[ $# -eq 1 ] || { echo "usage: safe-mode.sh count|no-config|boot-ok|status|ack|active" >&2; exit 2; }
	count
	;;
no-config)
	[ $# -eq 1 ] || { echo "usage: safe-mode.sh count|no-config|boot-ok|status|ack|active" >&2; exit 2; }
	no_config
	;;
boot-ok)
	[ $# -eq 1 ] || exit 2
	boot_ok
	;;
status)
	[ $# -eq 1 ] || exit 2
	status
	;;
ack)
	[ $# -eq 1 ] || exit 2
	ack
	;;
active)
	[ $# -eq 1 ] || exit 2
	active
	;;
*)
	echo "usage: safe-mode.sh count|no-config|boot-ok|status|ack|active" >&2
	exit 2
	;;
esac
