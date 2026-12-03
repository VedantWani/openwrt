'use strict';
'require view';
'require fs';
'require poll';
'require dom';

/*
 * XPON Fibre / SFP page (admin/status/odi-fibre): transceiver identity and
 * DDM, DDM limits, alarm flags, host SerDes and the switch MIB counters of
 * the host port (0) and the PON port (2).
 *
 * Source: /usr/sbin/odi-sfp (one JSON object).
 *
 * Read-only: no writes, no service reloads. Missing fields render "-".
 */

const BACKEND = '/usr/sbin/odi-sfp';
const POLL_INTERVAL = 10;

const PRE_STYLE = 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0';
const SCROLL_STYLE = 'overflow-x:auto';
const OK_STYLE = 'color:#2e7d32; font-weight:bold';
const WARN_STYLE = 'color:#b36b00; font-weight:bold';
const BAD_STYLE = 'color:#c62828; font-weight:bold';

const MEASUREMENTS = [
	{ key: 'temp_c', label: _('Temperature'), unit: '°C', digits: 2, flag: 'Temperature' },
	{ key: 'volt_v', label: _('Supply voltage'), unit: 'V', digits: 3, flag: 'Voltage' },
	{ key: 'bias_ma', label: _('Laser bias current'), unit: 'mA', digits: 2, flag: 'Bias Current' },
	{ key: 'tx_dbm', label: _('TX power'), unit: 'dBm', digits: 2, flag: 'Tx Power' },
	{ key: 'rx_dbm', label: _('RX power'), unit: 'dBm', digits: 2, flag: 'Rx Power' }
];

const GPON_ALARMS = {
	LOS: _('Loss of signal (LOS)'),
	LOF: _('Loss of frame (LOF)'),
	LOM: _('Loss of multiframe (LOM)'),
	SF: _('Signal fail (SF)'),
	SD: _('Signal degrade (SD)')
};

const SERDES_MODES = {
	'fiber1g': _('Fiber 1G (1000BASE-X)'),
	'2500basex': _('2500BASE-X'),
	'hisgmii': _('HiSGMII 2.5G')
};

/* [ label, counter name ] */
const TRAFFIC_ROWS = [
	[ _('Bytes received'), 'ifInOctets' ],
	[ _('Bytes sent'), 'ifOutOctets' ],
	[ _('Unicast received'), 'ifInUcastPkts' ],
	[ _('Unicast sent'), 'ifOutUcastPkts' ],
	[ _('Multicast received'), 'ifInMulticastPkts' ],
	[ _('Multicast sent'), 'ifOutMulticastPkts' ],
	[ _('Broadcast received'), 'ifInBroadcastPkts' ],
	[ _('Broadcast sent'), 'ifOutBroadcastPkts' ]
];

const ERROR_ROWS = [
	[ _('Discards received (bridge)'), 'dot1dTpPortInDiscards' ],
	[ _('Discards sent'), 'ifOutDiscards' ],
	[ _('Drop events'), 'etherStatsDropEvents' ],
	[ _('CRC / alignment errors'), 'etherStatsCRCAlignErrors' ],
	[ _('Symbol errors'), 'dot3StatsSymbolErrors' ],
	[ _('Fragments'), 'etherStatsFragments' ],
	[ _('Jabbers'), 'etherStatsJabbers' ],
	[ _('Undersize received'), 'etherStatsRxUndersizePkts' ],
	[ _('Undersize sent'), 'etherStatsTxUndersizePkts' ],
	[ _('Oversize received'), 'etherStatsRxOversizePkts' ],
	[ _('Oversize sent'), 'etherStatsTxOversizePkts' ],
	[ _('Collisions'), 'etherStatsCollisions' ],
	[ _('Single collision frames'), 'dot3StatsSingleCollisionFrames' ],
	[ _('Multiple collision frames'), 'dot3StatsMultipleCollisionFrames' ],
	[ _('Late collisions'), 'dot3StatsLateCollisions' ],
	[ _('Excessive collisions'), 'dot3StatsExcessiveCollisions' ],
	[ _('Deferred transmissions'), 'dot3StatsDeferredTransmissions' ],
	[ _('PAUSE received'), 'dot3InPauseFrames' ],
	[ _('PAUSE sent'), 'dot3OutPauseFrames' ],
	[ _('Unknown control opcodes'), 'dot3ControlInUnknownOpcodes' ]
];

/* [ label, counter name suffix ] */
const SIZE_BINS = [
	[ '64', '64Octets' ],
	[ '65–127', '65to127Octets' ],
	[ '128–255', '128to255Octets' ],
	[ '256–511', '256to511Octets' ],
	[ '512–1023', '512to1023Octets' ],
	[ '1024–1518', '1024to1518Octets' ],
	[ _('1519 and more'), '1519toMaxOctets' ]
];

/* Which <details> blocks the user opened; kept across the poll redraws. */
const openDetails = {};

function isNum(v) {
	return typeof v === 'number' && isFinite(v);
}

function fmt(v) {
	return (v === null || v === undefined || v === '') ? '-' : String(v);
}

function fmtValue(v, m) {
	return isNum(v) ? '%s %s'.format(v.toFixed(m.digits), m.unit) : '-';
}

function fmtCount(v) {
	return isNum(v) ? v.toLocaleString() : '-';
}

function fmtOctets(v) {
	if (!isNum(v))
		return '-';

	const units = [ 'B', 'KiB', 'MiB', 'GiB', 'TiB' ];
	let n = v, i = 0;

	while (n >= 1024 && i < units.length - 1) {
		n /= 1024;
		i++;
	}

	return i ? '%s %s (%s)'.format(n.toFixed(2), units[i], v.toLocaleString()) : '%d B'.format(v);
}

function fmtBool(v, yes, no) {
	if (v === true)
		return yes;

	return v === false ? no : '-';
}

function section(title, children) {
	return E('div', { 'class': 'cbi-section' }, [ E('h3', {}, title) ].concat(children));
}

function note(text) {
	return E('p', { 'class': 'cbi-section-descr' }, text);
}

function badge(text, style) {
	return E('span', { 'style': style }, text);
}

function cell(content, style) {
	const attrs = { 'class': 'td left' };

	if (style)
		attrs.style = style;

	return E('td', attrs, content);
}

function table(head, rows) {
	const trs = [];

	if (head)
		trs.push(E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
			return E('th', { 'class': 'th' }, h);
		})));

	rows.forEach(function(r) {
		trs.push(E('tr', { 'class': 'tr' }, r.map(function(c, i) {
			if (c && c.nodeName === 'TD')
				return c;

			return (!head && i === 0) ? E('th', { 'class': 'th' }, c) : cell(c);
		})));
	});

	return E('div', { 'style': SCROLL_STYLE }, E('table', { 'class': 'table' }, trs));
}

function details(id, title, content, forceOpen) {
	const attrs = {
		'toggle': function(ev) {
			openDetails[id] = ev.target.open;
		}
	};

	if (openDetails[id] !== undefined ? openDetails[id] : forceOpen)
		attrs.open = 'open';

	return E('details', attrs, [ E('summary', { 'style': 'cursor:pointer' }, title) ].concat(content));
}

function rawBlock(id, title, text, forceOpen) {
	return details(id, title, [ E('pre', { 'style': PRE_STYLE }, text || _('No output')) ], forceOpen);
}

/* 'alarm', 'warning', 'ok' or null when the value or every limit is unknown */
function judge(value, lim) {
	if (!isNum(value) || !lim)
		return null;

	if ((isNum(lim.alarm_low) && value < lim.alarm_low) ||
	    (isNum(lim.alarm_high) && value > lim.alarm_high))
		return 'alarm';

	if ((isNum(lim.warning_low) && value < lim.warning_low) ||
	    (isNum(lim.warning_high) && value > lim.warning_high))
		return 'warning';

	return [ lim.alarm_low, lim.alarm_high, lim.warning_low, lim.warning_high ].some(isNum) ? 'ok' : null;
}

function judgeBadge(state) {
	if (state === 'alarm')
		return badge(_('Alarm'), BAD_STYLE);

	if (state === 'warning')
		return badge(_('Warning'), WARN_STYLE);

	return state === 'ok' ? badge(_('In range'), OK_STYLE) : '-';
}

function flagBadge(state, level) {
	if (state === 'clear')
		return badge(_('Clear'), OK_STYLE);

	if (!state)
		return '-';

	return badge(state === 'occur' ? _('Active') : state, level === 'warning' ? WARN_STYLE : BAD_STYLE);
}

function identityCard(data) {
	const o = data.optics || {};
	const m = data.monitoring || {};
	const limits = data.limits || {};
	const rows = [
		[ _('Vendor'), fmt(o.vendor_name) ],
		[ _('Part number'), fmt(o.part_number) ]
	];

	MEASUREMENTS.forEach(function(d) {
		const state = judge(o[d.key], limits[d.key]);
		const style = state === 'alarm' ? BAD_STYLE : (state === 'warning' ? WARN_STYLE : null);
		const text = fmtValue(o[d.key], d);

		rows.push([ d.label, style ? badge(text, style) : text ]);
	});

	rows.push([ _('Digital diagnostics'), fmt(m.digital_diagnostics) ]);
	rows.push([ _('Calibration'), fmt(m.calibration) ]);
	rows.push([ _('RX power measurement'), fmt(m.rx_power_type) ]);
	rows.push([ _('Monitoring type byte'), fmt(m.type) ]);

	return section(_('SFP identity and live DDM'), [ table(null, rows) ]);
}

function limitsCard(data) {
	const o = data.optics || {};
	const limits = data.limits || {};
	const head = [ _('Measurement'), _('Current'), _('Low alarm'), _('Low warning'),
		_('High warning'), _('High alarm'), _('State') ];
	const rows = MEASUREMENTS.map(function(d) {
		const v = o[d.key];
		const lim = limits[d.key] || {};
		const state = judge(v, lim);

		function limit(name, crossed, style) {
			const x = lim[name];

			return cell(fmtValue(x, d), (isNum(v) && isNum(x) && crossed(x)) ? style : null);
		}

		return [
			d.label,
			cell(fmtValue(v, d), state === 'alarm' ? BAD_STYLE : (state === 'warning' ? WARN_STYLE : null)),
			limit('alarm_low', function(x) { return v < x; }, BAD_STYLE),
			limit('warning_low', function(x) { return v < x; }, WARN_STYLE),
			limit('warning_high', function(x) { return v > x; }, WARN_STYLE),
			limit('alarm_high', function(x) { return v > x; }, BAD_STYLE),
			judgeBadge(state)
		];
	});

	return section(_('DDM limits'), [
		table(head, rows),
		note(_('State compares the current value with the module thresholds; a crossed threshold is coloured. The flags below are reported by the stick itself.'))
	]);
}

function alarmsCard(data) {
	const alarms = data.alarms || {};
	const raw = data.raw || {};
	const trx = Array.isArray(alarms.transceiver) ? alarms.transceiver : [];
	const gpon = Array.isArray(alarms.gpon) ? alarms.gpon : [];
	const flags = {};
	const children = [];

	trx.forEach(function(f) { flags[f.name] = f.state; });

	const linkRows = gpon.map(function(f) {
		const key = f.name.replace(/^Alarm /, '');

		return [ GPON_ALARMS[key] || key, _('GPON'), flagBadge(f.state, 'alarm') ];
	});

	linkRows.push([ _('Optical LOS (receiver)'), _('Transceiver'), flagBadge(flags['Optical LOS'], 'alarm') ]);
	linkRows.push([ _('TX fault'), _('Transceiver'), _('Not reported by this firmware') ]);

	children.push(E('h4', {}, _('Link alarms')));
	children.push(table([ _('Alarm'), _('Source'), _('State') ], linkRows));

	const columns = [
		[ 'Alarm', 'low', 'alarm' ],
		[ 'Warning', 'low', 'warning' ],
		[ 'Warning', 'high', 'warning' ],
		[ 'Alarm', 'high', 'alarm' ]
	];

	children.push(E('h4', {}, _('DDM flags')));
	children.push(table(
		[ _('Measurement'), _('Low alarm'), _('Low warning'), _('High warning'), _('High alarm') ],
		MEASUREMENTS.map(function(d) {
			return [ d.label ].concat(columns.map(function(c) {
				return flagBadge(flags['%s %s %s'.format(c[0], d.flag, c[1])], c[2]);
			}));
		})));

	children.push(rawBlock('raw-alarms', _('Raw alarm text'),
		[ raw.alarm_status, raw.gpon_alarm_status ].filter(function(x) { return x; }).join('\n\n'),
		!trx.length || !gpon.length));

	return section(_('Alarm flags'), children);
}

function serdesCard(data) {
	const h = data.host || {};

	function mode(m) {
		return m ? (SERDES_MODES[m] || m) : '-';
	}

	const link = h.link === true ? badge(_('Up'), OK_STYLE)
		: (h.link === false ? badge(_('Down'), BAD_STYLE) : '-');
	const rows = [
		[ _('Link'), link ],
		[ _('Running mode'), mode(h.running) ],
		[ _('Configured mode (HOST_SERDES)'), mode(h.setting) ],
		[ _('Auto-negotiation'), fmtBool(h.autoneg, _('On'), _('Off')) ],
		[ _('Forced link'), fmtBool(h.forced, _('Yes'), _('No')) ],
		[ _('Host PAUSE'), fmtBool(h.pause, _('On'), _('Off')) ],
		[ _('Phase'), fmt(h.phase) ],
		[ _('Fallback'), h.fallback === '0' ? _('No') : (h.fallback === '1' ? _('Yes') : fmt(h.fallback)) ],
		[ _('Last event'), fmt(h.event) ],
		[ _('Message'), fmt(h.message) ]
	];
	const children = [];

	if (h.setting && h.running && h.setting !== h.running)
		children.push(E('div', { 'class': 'alert-message warning' },
			_('The running host mode differs from the configured one.')));

	children.push(table(null, rows));

	return section(_('Host SerDes'), children);
}

function statsCard(data) {
	const counters = data.counters || {};
	const raw = data.raw || {};
	const host = counters.port0 || {};
	const pon = counters.port2 || {};
	const head = [ _('Counter'), _('Host SFP (port 0)'), _('PON fibre (port 2)') ];
	const children = [
		note(_('Switch hardware counters since boot. "Received" means received by the switch on that port: from the host on port 0, from the fibre on port 2.'))
	];

	if (!counters.port0 || !counters.port2)
		children.push(E('div', { 'class': 'alert-message warning' },
			_('Port counters could not be parsed; see the raw output below.')));

	children.push(E('h4', {}, _('Traffic')));
	children.push(table(head, TRAFFIC_ROWS.map(function(r) {
		const f = /Octets$/.test(r[1]) ? fmtOctets : fmtCount;

		return [ r[0], f(host[r[1]]), f(pon[r[1]]) ];
	})));

	children.push(E('h4', {}, _('Discards, errors and PAUSE')));
	children.push(table(head, ERROR_ROWS.map(function(r) {
		function value(v) {
			return cell(fmtCount(v), v > 0 ? WARN_STYLE : null);
		}

		return [ r[0], value(host[r[1]]), value(pon[r[1]]) ];
	})));
	children.push(note(_('Non-zero values are coloured. The oversize counters also count full-size VLAN-tagged frames, so they are not errors by themselves.')));

	children.push(E('h4', {}, _('Frame sizes (bytes)')));
	children.push(table(
		[ _('Size'), _('Host received'), _('Host sent'), _('PON received'), _('PON sent') ],
		SIZE_BINS.map(function(b) {
			return [
				b[0],
				fmtCount(host['etherStatsRxPkts' + b[1]]),
				fmtCount(host['etherStatsTxPkts' + b[1]]),
				fmtCount(pon['etherStatsRxPkts' + b[1]]),
				fmtCount(pon['etherStatsTxPkts' + b[1]])
			];
		})));

	const names = Object.keys(host);

	Object.keys(pon).forEach(function(k) {
		if (names.indexOf(k) < 0)
			names.push(k);
	});

	if (names.length)
		children.push(details('all-counters', _('All counters'), [
			table(head, names.map(function(k) {
				return [ k, fmtCount(host[k]), fmtCount(pon[k]) ];
			}))
		]));

	children.push(rawBlock('raw-port0', _('Raw port 0 output'), raw.port0, !counters.port0));
	children.push(rawBlock('raw-port2', _('Raw port 2 output'), raw.port2, !counters.port2));

	return section(_('SFP and port statistics'), children);
}

function fetchData() {
	return fs.exec(BACKEND, []).then(function(res) {
		if (res.code !== 0)
			return { error: _('%s exited with code %d: %s').format(BACKEND, res.code, res.stderr || '') };

		try {
			return { data: JSON.parse(res.stdout) };
		}
		catch (e) {
			return { error: _('%s returned invalid JSON: %s').format(BACKEND, e.message), text: res.stdout };
		}
	}).catch(function(e) {
		return { error: _('Cannot run %s: %s').format(BACKEND, e.message) };
	});
}

function renderBody(result) {
	if (!result.data) {
		const nodes = [ E('div', { 'class': 'alert-message warning' }, result.error || _('No data')) ];

		if (result.text)
			nodes.push(rawBlock('raw-backend', _('Raw backend output'), result.text, true));

		return nodes;
	}

	const data = result.data;
	const raw = data.raw || {};
	const nodes = [ identityCard(data), limitsCard(data), alarmsCard(data), serdesCard(data), statsCard(data) ];

	nodes.push(section(_('Raw transceiver output'), [
		rawBlock('raw-optics', _('DDM, limits and monitoring type'),
			[ raw.optics, raw.limits, raw.monitoring_type ].filter(function(x) { return x; }).join('\n\n'),
			!(data.optics && data.optics.vendor_name))
	]));

	return nodes;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return fetchData();
	},

	render: function(initial) {
		const body = E('div', {});
		const stamp = E('small', {}, _('Last update: %s').format(new Date().toLocaleTimeString()));

		function refresh() {
			return fetchData().then(function(result) {
				dom.content(body, renderBody(result));
				dom.content(stamp, _('Last update: %s').format(new Date().toLocaleTimeString()));
			});
		}

		dom.content(body, renderBody(initial));

		poll.add(refresh, POLL_INTERVAL);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('XPON Fibre / SFP')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Read-only transceiver, host SerDes and port statistics. Refreshed every %d seconds.').format(POLL_INTERVAL)),
			E('p', {}, stamp),
			body
		]);
	}
});
