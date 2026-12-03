#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
#
# check.py FILE PATH=JSON ...
#
# Loads FILE as JSON and asserts each PATH (dotted, e.g. gpon.o_state) equals
# the JSON literal JSON. A float expectation matches within 0.01. PATH=null
# means the key must be present and null. Exits 1 on the first mismatch.
# Run with -I so no local module can shadow json.

import json
import sys


def lookup(doc, path):
    cur = doc
    for part in path.split("."):
        if isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        elif isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            raise KeyError(path)
    return cur


def same(actual, expected):
    if isinstance(expected, float) and isinstance(actual, (int, float)):
        return abs(actual - expected) < 0.01
    return actual == expected


def main():
    if len(sys.argv) < 3:
        print("usage: check.py FILE PATH=JSON ...", file=sys.stderr)
        return 2
    with open(sys.argv[1], encoding="utf-8") as f:
        try:
            doc = json.load(f)
        except json.JSONDecodeError as e:
            print("invalid JSON: %s" % e)
            return 1
    for arg in sys.argv[2:]:
        path, _, raw = arg.partition("=")
        expected = json.loads(raw)
        try:
            actual = lookup(doc, path)
        except KeyError:
            print("missing %s" % path)
            return 1
        if not same(actual, expected):
            print("%s: got %r, want %r" % (path, actual, expected))
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
