'use strict';
'require view';
'require fs';
'require poll';
'require dom';

/*
 * XPON Statistics page: read-only view of the switch MIB counters of the host
 * SFP port (0) and the PON port (2).
 *
 * Source: /usr/sbin/odi-portstats (JSON). Counters run since boot; nothing is
 * reset or written here. Missing values render "-".
 */

const POLL_INTERVAL = 10;

const PRE_STYLE = 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0';

const PORTS = [
	{ id: '0', label: _('Host (SFP)') },
	{ id: '2', label: _('PON (fibre)') }
];

const SIZES = [ '64', '65-127', '128-255', '256-511', '512-1023', '1024-1518', '1519+' ];

/* [ key in "errors", label, highlight when non-zero ] */
const ERRORS = [
	[ 'in_discards', _('Received frames discarded by the bridge'), true ],
	[ 'out_discards', _('Outgoing frames discarded'), true ],
	[ 'drop_events', _('Drop events'), true ],
	[ 'crc_align', _('CRC / alignment errors'), true ],
	[ 'symbol', _('Symbol errors'), true ],
	[ 'fragments', _('Fragments'), true ],
	[ 'jabbers', _('Jabbers'), true ],
	[ 'collisions', _('Collisions'), true ],
	[ 'single_collisions', _('Single-collision frames'), true ],
	[ 'multiple_collisions', _('Multiple-collision frames'), true ],
	[ 'late_collisions', _('Late collisions'), true ],
	[ 'excessive_collisions', _('Excessive collisions'), true ],
	[ 'deferred_tx', _('Deferred transmissions'), true ],
	[ 'rx_undersize', _('Undersize, received'), true ],
	[ 'tx_undersize', _('Undersize, sent'), true ],
	[ 'rx_oversize', _('Oversize, received'), false ],
	[ 'tx_oversize', _('Oversize, sent'), false ],
	[ 'unknown_control', _('Unknown control opcodes received'), true ]
];

function fetchStats() {
	return fs.exec('/usr/sbin/odi-portstats', []).then(function(res) {
		const out = (res && res.stdout) || '';

		if (!res || res.code !== 0)
			return {
				error: _('odi-portstats failed: %s').format((res && (res.stderr || res.code)) || '-'),
				text: out
			};

		try {
			return { data: JSON.parse(out) };
		}
		catch (e) {
			return { error: _('odi-portstats returned invalid JSON.'), text: out };
		}
	}).catch(function(e) {
		return { error: _('Cannot run odi-portstats: %s').format(e.message || e) };
	});
}

/* Strings are passed to E() inside arrays so they become text nodes. */
function section(title, body) {
	return E('div', { 'class': 'cbi-section' }, [ E('h3', {}, [ title ]) ].concat(body));
}

function note(text) {
	return E('p', { 'class': 'cbi-section-descr' }, [ text ]);
}

function table(head, rows) {
	return E('div', { 'style': 'overflow-x:auto' }, [
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
				return E('th', { 'class': 'th' }, [ h ]);
			}))
		].concat(rows.map(function(r) {
			return E('tr', { 'class': 'tr' }, r.map(function(c) {
				return E('td', { 'class': 'td left' }, [ c ]);
			}));
		})))
	]);
}

function isNum(v) {
	return typeof v === 'number' && isFinite(v);
}

function count(v) {
	return isNum(v) ? v.toLocaleString() : '-';
}

function bytes(v) {
	if (!isNum(v))
		return '-';

	const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB' ];
	let n = v, i = 0;

	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}

	return i ? '%s %s (%s B)'.format(n.toFixed(2), units[i], v.toLocaleString()) : '%d B'.format(v);
}

function sum(values) {
	return values.every(isNum)
		? values.reduce(function(a, b) { return a + b; }, 0)
		: null;
}

function pick(port, group, dir, key) {
	let v = port && port[group];

	if (v && dir)
		v = v[dir];

	return v ? v[key] : null;
}

function trafficSection(ports) {
	const rows = [];

	[ [ 'rx', _('Received') ], [ 'tx', _('Sent') ] ].forEach(function(d) {
		function row(label, fn) {
			rows.push([ '%s: %s'.format(d[1], label) ].concat(PORTS.map(function(p) {
				return fn(function(key) { return pick(ports[p.id], 'traffic', d[0], key); });
			})));
		}

		row(_('bytes'), function(get) { return bytes(get('bytes')); });
		row(_('frames, total'), function(get) {
			return count(sum([ get('unicast'), get('multicast'), get('broadcast') ]));
		});
		row(_('unicast'), function(get) { return count(get('unicast')); });
		row(_('multicast'), function(get) { return count(get('multicast')); });
		row(_('broadcast'), function(get) { return count(get('broadcast')); });
	});

	return section(_('Totals'), [
		table([ _('Counter') ].concat(PORTS.map(function(p) { return p.label; })), rows),
		note(_('Directions are as seen by each switch port: the host port receives from your router, the PON port receives from the fibre.'))
	]);
}

function errorSection(ports) {
	const rows = ERRORS.map(function(e) {
		return [ e[1] ].concat(PORTS.map(function(p) {
			const v = pick(ports[p.id], 'errors', null, e[0]);

			return (e[2] && v > 0)
				? E('strong', { 'style': 'color:#c00' }, [ count(v) ])
				: count(v);
		}));
	});

	return section(_('Errors and drops'), [
		table([ _('Counter') ].concat(PORTS.map(function(p) { return p.label; })), rows),
		note(_('Non-zero values are highlighted, except oversize: it counts frames longer than 1518 bytes, which includes full-size VLAN-tagged frames and is not by itself a fault.'))
	]);
}

function pauseSection(ports) {
	const rows = [
		[ 'dot3InPauseFrames', _('PAUSE frames received') ],
		[ 'dot3OutPauseFrames', _('PAUSE frames sent') ]
	].map(function(r) {
		return [ r[1] ].concat(PORTS.map(function(p) {
			return count(pick(ports[p.id], 'pause', null, r[0]));
		}));
	});

	return section(_('Flow control (PAUSE)'), [
		table([ _('Counter') ].concat(PORTS.map(function(p) { return p.label; })), rows)
	]);
}

function sizeSection(ports) {
	const cols = [];

	PORTS.forEach(function(p) {
		[ [ 'rx', _('received') ], [ 'tx', _('sent') ] ].forEach(function(d) {
			const values = SIZES.map(function(s) {
				return pick(ports[p.id], 'frame_sizes', d[0], s);
			});

			cols.push({ label: '%s %s'.format(p.label, d[1]), values: values, total: sum(values) });
		});
	});

	const rows = SIZES.map(function(s, i) {
		return [ s ].concat(cols.map(function(c) {
			const v = c.values[i];

			if (!isNum(v) || !c.total)
				return count(v);

			return '%s (%s%%)'.format(count(v), (100 * v / c.total).toFixed(1));
		}));
	});

	rows.push([ _('Total') ].concat(cols.map(function(c) { return count(c.total); })));

	return section(_('Frame size distribution'), [
		table([ _('Frame size (bytes)') ].concat(cols.map(function(c) { return c.label; })), rows),
		note(_('Percentages are of all frames in that column.'))
	]);
}

function allSection(ports) {
	const names = [];

	PORTS.forEach(function(p) {
		Object.keys((ports[p.id] && ports[p.id].counters) || {}).forEach(function(k) {
			if (names.indexOf(k) < 0)
				names.push(k);
		});
	});

	if (!names.length)
		return section(_('All counters'), [ note(_('No counters reported.')) ]);

	return section(_('All counters'), [
		table([ _('MIB name') ].concat(PORTS.map(function(p) { return p.label; })), names.map(function(k) {
			return [ k ].concat(PORTS.map(function(p) {
				return count(pick(ports[p.id], 'counters', null, k));
			}));
		}))
	]);
}

function rawBlock(title, text, open) {
	return E('details', { 'class': 'cbi-section', 'open': open ? '' : null }, [
		E('summary', {}, [ title ]),
		E('pre', { 'style': PRE_STYLE }, [ text ])
	]);
}

function renderBody(res, rawOpen) {
	const data = res.data || {};
	const ports = data.ports || {};
	const nodes = [];

	if (res.error) {
		nodes.push(E('div', { 'class': 'alert-message warning' }, [ res.error ]));

		if (res.text)
			nodes.push(E('pre', { 'style': PRE_STYLE }, [ res.text ]));

		return nodes;
	}

	PORTS.forEach(function(p) {
		const port = ports[p.id];

		if (!port || !port.traffic)
			nodes.push(E('div', { 'class': 'alert-message warning' }, [
				_('No counters for %s (switch port %s).').format(p.label, p.id)
			]));
	});

	if (isNum(data.uptime_s))
		nodes.push(note(_('Counting since boot: %s ago.').format('%t'.format(data.uptime_s))));

	nodes.push(trafficSection(ports));
	nodes.push(errorSection(ports));
	nodes.push(pauseSection(ports));
	nodes.push(sizeSection(ports));
	nodes.push(allSection(ports));

	PORTS.forEach(function(p, i) {
		if (ports[p.id] && ports[p.id].raw)
			nodes.push(rawBlock(_('Raw output: %s').format(p.label), ports[p.id].raw, rawOpen[i]));
	});

	return nodes;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return fetchStats();
	},

	render: function(initial) {
		const body = E('div', {}, renderBody(initial, []));
		const stamp = E('small', {}, [ _('Last update: %s').format(new Date().toLocaleTimeString()) ]);

		function refresh() {
			return fetchStats().then(function(res) {
				/* keep the raw blocks the reader opened */
				const open = Array.prototype.map.call(body.querySelectorAll('details'), function(d) {
					return d.open;
				});

				dom.content(body, renderBody(res, open));
				dom.content(stamp, [ _('Last update: %s').format(new Date().toLocaleTimeString()) ]);
			});
		}

		poll.add(refresh, POLL_INTERVAL);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('XPON Statistics') ]),
			E('div', { 'class': 'cbi-section' }, [
				note(_('Hardware switch counters for the host port and the PON port. All values are totals since boot, not rates. ' +
				       'Refreshed every %d seconds; read-only, nothing is reset.').format(POLL_INTERVAL)),
				stamp
			]),
			body
		]);
	}
});
