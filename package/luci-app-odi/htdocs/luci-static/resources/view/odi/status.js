'use strict';
'require view';
'require fs';
'require poll';
'require dom';

/*
 * Live status page for the ODI DFP-34X-2C2, laid out like the odi-oss
 * Status screen. Read-only: it never posts a form. Two reads, two rhythms:
 *   - `/usr/sbin/odi-status summary`, polled every POLL_INTERVAL seconds,
 *     feeds the cards and the detail tables
 *   - `/usr/sbin/odi-status topology` returns the raw `omcli mib get` lines
 *     for the twelve MIB classes the OMCI path is built from, with
 *     `# class N` markers between them. It is fetched when the page opens and
 *     when Read again is pressed, never on the poll.
 *
 * The topology graph is a port of odi-oss web/topology.js: every connector is
 * a pointer attribute the OLT set (or the TP type 3 resolution omcid uses),
 * and a pointer that names a missing entity is reported, not guessed.
 *
 * Top to bottom:
 *   - a status strip: model name, PON mode badge, O-state and ONU-ID,
 *     receive power
 *   - "The stick": Fibre, Optics, SoC (CPU, memory, XPON, switch), Host lane,
 *     Router
 *   - PON link: OLT, fibre/splitter and this ONU, with its allocations
 *   - Cable estimate: an optical-budget guess at the fibre length; built once,
 *     so its inputs survive the poll, and never written to the stick
 *   - Receive and Transmit power, each against its class B+ window
 *   - Registration: the O1..O5 ladder and one check per gate, a verdict and
 *     the line-up time
 *   - Transceiver: temperature, supply voltage, bias current, alarms
 *   - Topology: the OMCI path as a nine column graph
 *   - the detailed tables of the earlier status page (ONU, optics table,
 *     alarms, OMCI counters, provision, T-CONT/GEM/VLAN/service rows)
 *
 * Every value from odi-status is a number, a string or null. null is drawn
 * as "-". Nothing is inferred: a gate with no data is "-", not "missing".
 * With odi_gpon or omcli absent (the QEMU boot test, a PON that is down),
 * the page still renders, with dashes.
 *
 * Data keys read from odi-status (see its summary() for the producer):
 *   gpon.{state,onu_id,sn,serial,laser,alarms,status_present,o_state,
 *         in_state_s,alarm_status_text,onu_state_text,optics.*,alloc_ids,
 *         pon_mode,pon_mode_source,pon_down_mbps,pon_up_mbps,pon_tol_dbm,
 *         pon_id_text}  (a missing pon_mode is drawn as unknown)
 *   optics.{rx_dbm,tx_dbm,temp_c,volt_v,bias_ma,vendor_name,part_number}
 *   omci.{mib_sync,reregister,registered,...}
 *   provision.{rows,tconts,gem_ports,vlans,services,mib_data_sync,...}
 *   sys.{cpu_busy_pct,mem_total_kib,mem_free_kib,mem_avail_kib,sample_s}
 *   net["eth0.2"|"br0"].{rx_bytes,tx_bytes,rx_bps,tx_bps}
 *   host.{lane_setting,lane_running,link}
 */

const POLL_INTERVAL = 5;

/* Service-traffic history for the line chart; one sample per poll, ten
 * minutes. Each sample is { t: ms, down: bit/s or null, up: bit/s or null };
 * a failed read or a missing rate stays null and is drawn as a gap. */
const TRAFFIC_HISTORY = [];
const TRAFFIC_HISTORY_MAX = 120;

/* Chart geometry in viewBox units; the SVG scales to the card width. */
const CHART = { w: 600, h: 230, left: 78, right: 14, top: 30, bottom: 40 };
const CHART_DOWN = '#1e88e5';
const CHART_UP = '#e8710a';

/* Class B+ windows in dBm, and the scale each bar is drawn on. */
const RX_WINDOW = [ -27.0, -8.0 ];
const TX_WINDOW = [ 0.5, 5.0 ];
const RX_SCALE = [ -30, -5 ];
const TX_SCALE = [ -2, 7 ];

const COLOR = {
	ok: '#3a9d3a',
	warn: '#d89600',
	bad: '#c62828',
	unknown: '#9e9e9e'
};

const O_STATES = [
	{ n: 1, label: _('O1 Initial') },
	{ n: 2, label: _('O2 Standby') },
	{ n: 3, label: _('O3 Serial number') },
	{ n: 4, label: _('O4 Ranging') },
	{ n: 5, label: _('O5 In service') }
];

const LANE_LABELS = {
	fiber1g: _('1G (Fiber 1G, 1000BASE-X)'),
	'2500basex': _('2.5G (2500BASE-X)'),
	hisgmii: _('HiSGMII (3.125 Gbaud)')
};

/* PON mode badge colour and nominal line rates in Mbit/s, used only when
 * odi-status reports the mode but no rate. */
const PON_MODES = {
	GPON: { color: '#2e7d32', down: 2488, up: 1244 },
	EPON: { color: '#1565c0', down: 1250, up: 1250 },
	Ethernet: { color: '#757575', down: null, up: null },
	unknown: { color: '#757575', down: null, up: null }
};

/* Cable estimate: the OLT must report launch power, or the viewer must enter
 * a measured value. A nominal launch is not a measurement and is not used.
 * Class B+ is a 28 dB optical budget over 20 km with a 1:32 splitter; a raw
 * division by the fibre attenuation is not a cable length once the budget is
 * exceeded. */
const GPON_BUDGET_DB = 28.0;
const GPON_REACH_M = 20000;
const SPLITTER_DB = [ 0, 3.5, 7.2, 10.5, 13.5, 16.5, 20.5 ];
const ATTENUATION = [
	{ db: 0.25, label: _('0.25 dB/km (1490 nm)') },
	{ db: 0.35, label: _('0.35 dB/km (1310 nm)') }
];

/* The viewer's inputs: kept in the page only. launch is the typed text, or
 * null to follow the reported (or nominal) value. */
const CABLE = { launch: null, splitter: 0, atten: 0.25 };

/* gpon keys rendered by the cards or the ONU table, so the driver table skips them. */
const GPON_HANDLED = [
	'state', 'serial', 'sn', 'optics', 'alarms', 'alarm_status_text', 'onu_state_text',
	'status_present', 'o_state', 'in_state_s', 'onu_id', 'alloc_ids', 'enc_ports', 'laser',
	'pon_mode', 'pon_mode_source', 'pon_down_mbps', 'pon_up_mbps', 'pon_tol_dbm', 'pon_id_text'
];

const PROVISION_LABELS = {
	rows: _('Rows'),
	tconts: _('T-CONTs'),
	gem_ports: _('GEM ports'),
	vlans: _('VLANs'),
	services: _('Services'),
	mib_data_sync: _('MIB data sync')
};

const OPTICS_FIELDS = [
	[ [ 'vendor', 'vendor_name' ], _('Vendor') ],
	[ [ 'part', 'part_number' ], _('Part number') ],
	[ [ 'temperature' ], _('Temperature') ],
	[ [ 'voltage' ], _('Supply voltage') ],
	[ [ 'bias', 'bias_current' ], _('Bias current') ],
	[ [ 'tx_power' ], _('TX power') ],
	[ [ 'rx_power' ], _('RX power') ]
];

/* Service table columns; each lists the key spellings accepted from odi-status text. */
const SERVICE_COLUMNS = [
	{ label: 'SERVID', keys: [ 'servid', 'serv_id', 'service_id' ] },
	{ label: 'DIRECTION', keys: [ 'direction', 'dir' ] },
	{ label: 'USFID', keys: [ 'usfid', 'unfid' ] },
	{ label: 'DSFID', keys: [ 'dsfid' ] },
	{ label: 'UNIMASK', keys: [ 'unimask' ] },
	{ label: 'OUT TAG VID', keys: [ 'out_tag_vid', 'out_vid' ] },
	{ label: 'OUT TAG PRI', keys: [ 'out_tag_pri', 'out_pri' ] }
];

const PRE_STYLE = 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0';

/* ---------- value helpers: every one of these accepts null and returns text or a number ---------- */

function num(v) {
	if (typeof v === 'number')
		return isFinite(v) ? v : null;

	if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)))
		return Number(v);

	return null;
}

function str(v) {
	if (v === null || v === undefined || v === '')
		return '-';

	return String(v);
}

function fmt(v) {
	if (v === null || v === undefined || v === '')
		return '-';

	if (typeof v === 'object')
		return JSON.stringify(v);

	return String(v);
}

function fixed(v, digits, unit) {
	const n = num(v);

	if (n === null)
		return '-';

	return n.toFixed(digits) + (unit ? ' ' + unit : '');
}

function fmtRate(bps) {
	const n = num(bps);

	if (n === null)
		return '-';

	if (n >= 1e6)
		return (n / 1e6).toFixed(2) + ' Mbit/s';

	if (n >= 1e3)
		return (n / 1e3).toFixed(0) + ' kbit/s';

	return n.toFixed(0) + ' bit/s';
}

function fmtMiB(kib) {
	const n = num(kib);

	return n === null ? '-' : (n / 1024).toFixed(0);
}

function fmtBytes(b) {
	const n = num(b);

	if (n === null)
		return '-';

	if (n >= 1048576)
		return (n / 1048576).toFixed(1) + ' MiB';

	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' KiB';

	return n + ' B';
}

function pad2(n) {
	return (n < 10 ? '0' : '') + n;
}

/* Seconds as "2d 03h", "1h 05m" or "4m 09s". */
function fmtDuration(seconds) {
	const n = num(seconds);

	if (n === null || n < 0)
		return '-';

	const s = Math.floor(n);
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);

	if (d > 0)
		return d + 'd ' + pad2(h) + 'h';

	if (h > 0)
		return h + 'h ' + pad2(m) + 'm';

	return m + 'm ' + pad2(s % 60) + 's';
}

function oLabel(o) {
	const n = num(o);

	if (n === null)
		return '-';

	for (let i = 0; i < O_STATES.length; i++) {
		if (O_STATES[i].n === n)
			return O_STATES[i].label;
	}

	return 'O' + n;
}

function inWindow(v, win) {
	return v !== null && v >= win[0] && v <= win[1];
}

function dot(color) {
	return E('span', {
		'style': 'display:inline-block; width:.7em; height:.7em; border-radius:50%; margin-right:.4em; background:' + color
	});
}

function badge(state, failText) {
	if (state === true)
		return E('span', { 'class': 'label success' }, '✓ ' + _('OK'));

	if (state === false)
		return E('span', { 'class': 'label danger' }, '✗ ' + (failText || _('Missing')));

	return E('span', { 'class': 'label notice' }, '-');
}

function section(title, body) {
	return E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, title),
		body
	]);
}

function card(title, body, extraStyle) {
	return E('div', {
		'class': 'cbi-section',
		'style': 'flex:1 1 20em; min-width:0;' + (extraStyle || '')
	}, [
		E('h3', {}, title),
		body
	]);
}

function preBlock(text) {
	return E('pre', { 'style': PRE_STYLE }, text);
}

function lines(text) {
	if (typeof text !== 'string')
		return [];

	return text.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
}

/* ---------- PON mode and line rates ---------- */

function modeBadge(m) {
	return E('span', {
		'class': 'odi-pon-mode',
		'title': m.ponModeSource || _('PON mode not reported'),
		'style': 'display:inline-block; padding:.1em .6em; border-radius:4px; font-weight:bold; color:#fff; background:' +
			PON_MODES[m.ponMode].color
	}, m.ponMode === 'unknown' ? _('unknown') : m.ponMode);
}

/* 2488 -> "2.488", 1250 -> "1.25" */
function gbit(mbps) {
	return mbps === null ? '-' : String(Number((mbps / 1000).toFixed(3)));
}

function lineRates(m) {
	if (m.ponDown === null && m.ponUp === null)
		return _('PON line rate: -');

	return _('%s Gbit/s down / %s Gbit/s up').format(gbit(m.ponDown), gbit(m.ponUp));
}

/* ---------- the stick diagram ---------- */

function tile(title, color, rows) {
	return E('div', {
		'style': 'border:1px solid rgba(128,128,128,.5); border-radius:6px; padding:.5em .7em; min-width:0'
	}, [
		E('div', { 'style': 'font-weight:bold; margin-bottom:.3em' }, [ dot(color), title ]),
		E('div', { 'style': 'font-size:90%; line-height:1.5' }, rows.map(function(r) {
			return E('div', {}, r);
		}))
	]);
}

/* Unlike inWindow() alone, "no reading" stays apart from "out of window". */
function lightColor(v, win) {
	if (v === null)
		return COLOR.unknown;

	return inWindow(v, win) ? COLOR.ok : COLOR.warn;
}

/* The colour is never the only cue: this text goes next to it. */
function lightText(v, win) {
	if (v === null)
		return _('No reading');

	if (inWindow(v, win))
		return _('In window');

	return v < win[0] ? _('Warning: below window') : _('Warning: above window');
}

function statusStrip(m) {
	const gponColor = m.o === null ? COLOR.unknown : (m.o === 5 ? COLOR.ok : COLOR.warn);
	const rxColor = lightColor(m.rx, RX_WINDOW);

	return E('div', {
		'class': 'cbi-section',
		'style': 'display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.5em 1.5em; ' +
			'padding:.6em .9em; border:1px solid rgba(128,128,128,.5); border-radius:6px'
	}, [
		E('strong', {}, 'ODI DFP-34X-2C2'),
		E('span', {}, [ modeBadge(m), ' ' + lineRates(m) + ' · ' + _('shared line rate') ]),
		E('span', {}, [ dot(gponColor), oLabel(m.o) + ' · ' + _('ONU-ID %s').format(str(m.onu)) ]),
		E('span', {}, [ dot(rxColor), _('RX %s').format(fixed(m.rx, 1, 'dBm')) + ' · ' + lightText(m.rx, RX_WINDOW) ])
	]);
}

/* One direction of the fibre: arrow, power, window state and traffic rate. */
function lightRow(arrow, title, v, win, rateText) {
	return E('div', {
		'style': 'display:flex; gap:.5em; margin:.4em 0; padding-left:.5em; border-left:4px solid ' + lightColor(v, win)
	}, [
		E('span', { 'aria-hidden': 'true', 'style': 'font-size:160%; font-weight:bold; color:' + lightColor(v, win) }, arrow),
		E('div', { 'style': 'min-width:0' }, [
			E('div', {}, title),
			E('div', { 'style': 'font-size:140%; font-weight:bold' }, fixed(v, 1, 'dBm')),
			E('div', {}, lightText(v, win)),
			E('div', {}, rateText)
		])
	]);
}

/* Decorative link between two parts of the diagram. */
function connector() {
	return E('div', {
		'aria-hidden': 'true',
		'style': 'flex:0 0 1em; align-self:center; border-top:2px dashed rgba(128,128,128,.7)'
	});
}

function column(basis, node) {
	return E('div', { 'style': 'display:grid; flex:1 1 ' + basis + '; min-width:0' }, [ node ]);
}

/* ---------- bridge-mode overview ---------- */

function serviceVlans(m) {
	const out = [];

	m.traffic.services.forEach(function(s) {
		if (s.vlan !== null && out.indexOf(s.vlan) < 0)
			out.push(s.vlan);
	});

	if (!out.length && m.vlanVid !== null)
		out.push(Number(m.vlanVid));

	return out;
}

function bridgeCard(m) {
	const vlans = serviceVlans(m).map(function(v) { return 'VLAN ' + v; });
	const tagging = m.vlanMode === '1'
		? _('Stick tags VLAN %s on untagged frames').format(m.vlanVid || '?')
		: (m.vlanMode === '0' ? _('Transparent (the router tags)') : '-');

	return card(_('Bridge mode'), E('div', {}, [
		E('p', { 'class': 'cbi-section-descr' },
			_('The stick forwards the service VLANs in hardware between the host SFP port and the PON. It does not route, NAT or terminate them.')),
		pairsTable([
			[ _('Mode'), _('Layer 2 bridge') ],
			[ _('Service VLANs'), vlans.length ? vlans.join(', ') : '-' ],
			[ _('Host tagging'), tagging ],
			[ _('Management'), _('Untagged on eth0.2 / br0; never on a service VLAN') ],
			[ _('br0.100'), _('Not created') ]
		]),
		E('small', {}, _('The tagging mode is set on Network → XPON VLAN. The service VLAN is switched by the XPON, not by a Linux bridge.'))
	]), 'flex-basis:100%;');
}

function flowBox(title, color, rows) {
	return E('div', {
		'style': 'flex:1 1 9em; min-width:8em; border:1px solid rgba(128,128,128,.45); border-top:3px solid ' +
			(color || COLOR.unknown) + '; border-radius:8px; padding:.5em; background:rgba(128,128,128,.04)'
	}, [ E('div', { 'style': 'font-weight:bold; margin-bottom:.3em' }, title) ].concat(rows));
}

function flowText(text) {
	return E('div', { 'style': 'font-size:90%; line-height:1.35' }, text);
}

function trafficFlowCard(m) {
	const vlans = serviceVlans(m).map(function(v) { return 'VLAN ' + v; });
	const onuColor = m.o === null ? COLOR.unknown : (m.o === 5 ? COLOR.ok : COLOR.warn);
	const laneColor = m.lane === null ? COLOR.unknown : ((m.link === 0 || m.laneRunning === null) ? COLOR.warn : COLOR.ok);

	const arrow = E('div', {
		'style': 'flex:0 0 2em; align-self:center; text-align:center; font-weight:bold; font-size:1.2em'
	}, '→');

	return card(_('How the traffic flows'), E('div', {}, [
		E('p', { 'class': 'cbi-section-descr' },
			_('Bridge mode: the host router tags the service VLANs; the RTL9602C switch forwards them to the GPON MAC and the OLT. The CPU sees only management and OMCI.')),
		E('div', { 'style': 'display:flex; flex-wrap:wrap; align-items:stretch; gap:.4em' }, [
			flowBox(_('Host / router'), COLOR.ok, [
				flowText(_('Bridge mode')),
				flowText(vlans.length ? vlans.join(', ') + _(' tagged') : _('No service VLAN reported')),
				flowText(_('No NAT or routing'))
			]),
			arrow,
			flowBox(_('SFP port'), laneColor, [
				flowText(m.lane ? (LANE_LABELS[m.lane] || m.lane) : '-'),
				flowText(m.link === 1 ? _('Link up') : (m.link === 0 ? _('Link down') : '-'))
			]),
			arrow,
			flowBox(_('Switch'), COLOR.ok, [
				flowText('RTL9602C'),
				flowText(_('Hardware switching')),
				flowText(_('Service VLANs in hardware'))
			]),
			arrow,
			flowBox(_('GPON MAC'), onuColor, [
				modeBadge(m),
				flowText(_('%s · ONU-ID %s').format(oLabel(m.o), str(m.onu)))
			]),
			arrow,
			flowBox(_('OLT'), PON_MODES[m.ponMode].color, [
				flowText(_('Down %s Gbit/s shared').format(gbit(m.ponDown))),
				flowText(_('Up %s Gbit/s shared').format(gbit(m.ponUp)))
			])
		]),
		E('div', { 'style': 'margin-top:.5em' }, [
			E('strong', {}, _('Service traffic now: ')),
			_('down %s, up %s').format(fmtRate(m.traffic.pon.inBps), fmtRate(m.traffic.pon.outBps))
		])
	]), 'flex-basis:100%;');
}

function pctText(v) {
	if (v === null)
		return '-';

	return v < 0.01 ? _('<0.01 %') : v.toFixed(2) + ' %';
}

function usageBar(pct, color) {
	const w = pct === null ? 0 : Math.max(0, Math.min(100, pct));

	return E('div', {
		'style': 'height:.6em; margin-top:.3em; background:rgba(128,128,128,.2); border-radius:3px; overflow:hidden'
	}, [
		E('div', { 'style': 'height:100%; width:' + w.toFixed(2) + '%; background:' + color })
	]);
}

function recordTraffic(m) {
	const pon = m ? m.traffic.pon : null;
	const rate = function(v) {
		return v !== undefined && v !== null && v >= 0 ? v : null;
	};

	TRAFFIC_HISTORY.push({
		t: Date.now(),
		down: pon ? rate(pon.inBps) : null,
		up: pon ? rate(pon.outBps) : null
	});

	while (TRAFFIC_HISTORY.length > TRAFFIC_HISTORY_MAX)
		TRAFFIC_HISTORY.shift();
}

/* Y axis: four equal steps of 1, 2, 2.5 or 5 times a power of ten, with one
 * unit for all labels. An idle line is drawn on a 0..1 kbit/s scale. */
function rateScale(peak) {
	const raw = Math.max(peak, 1000) / 4;
	const pow = Math.pow(10, Math.floor(Math.log10(raw)));
	const step = pow * [ 1, 2, 2.5, 5, 10 ].find(function(f) { return f * pow >= raw; });
	const max = step * 4;
	const unit = max >= 1e9 ? [ 1e9, 'Gbit/s' ] : max >= 1e6 ? [ 1e6, 'Mbit/s' ] : [ 1e3, 'kbit/s' ];

	return { max: max, step: step, div: unit[0], unit: unit[1] };
}

function svgNode(tag, attrs, children) {
	const node = document.createElementNS('http://www.w3.org/2000/svg', tag);

	Object.keys(attrs).forEach(function(k) { node.setAttribute(k, attrs[k]); });
	[].concat(children === undefined ? [] : children).forEach(function(c) {
		node.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
	});

	return node;
}

function trafficChart() {
	const title = _('Service traffic, last 10 minutes');
	const span = TRAFFIC_HISTORY_MAX * POLL_INTERVAL * 1000;
	const now = TRAFFIC_HISTORY.length ? TRAFFIC_HISTORY[TRAFFIC_HISTORY.length - 1].t : 0;
	const samples = TRAFFIC_HISTORY.filter(function(s) { return now - s.t <= span; });
	const peak = samples.reduce(function(a, s) {
		return Math.max(a, s.down || 0, s.up || 0);
	}, 0);
	const scale = rateScale(peak);
	const x0 = CHART.left;
	const x1 = CHART.w - CHART.right;
	const y0 = CHART.h - CHART.bottom;
	const y1 = CHART.top;
	const px = function(t) { return (x1 - (now - t) / span * (x1 - x0)).toFixed(1); };
	const py = function(v) { return (y0 - v / scale.max * (y0 - y1)).toFixed(1); };
	const text = function(x, y, anchor, label) {
		return svgNode('text', { x: x, y: y, 'text-anchor': anchor, 'font-size': 12, fill: 'currentColor' }, label);
	};
	const line = function(ax, ay, bx, by, opacity) {
		return svgNode('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'currentColor', 'stroke-opacity': opacity });
	};
	const parts = [ svgNode('title', {}, title) ];

	for (let i = 0; i <= 4; i++) {
		const v = scale.step * i;

		parts.push(line(x0, py(v), x1, py(v), i === 0 ? 0.5 : 0.15));
		parts.push(text(x0 - 6, Number(py(v)) + 4, 'end', String(Number((v / scale.div).toFixed(3)))));
	}

	for (let min = 10; min >= 0; min -= 2) {
		const x = px(now - min * 60000);

		parts.push(line(x, y1, x, y0, min === 10 ? 0.5 : 0.15));
		parts.push(text(x, y0 + 16, min === 0 ? 'end' : 'middle', min === 0 ? _('now') : _('-%d min').format(min)));
	}

	parts.push(text((x0 + x1) / 2, CHART.h - 6, 'middle', _('Time')));
	parts.push(text(4, 16, 'start', _('Rate (%s)').format(scale.unit)));

	/* A run is a stretch of adjacent readings. A null rate or a pause in the
	 * polling (background tab, slow read) ends it, so nothing is interpolated
	 * across missing data. A run of one is a dot. */
	[ [ 'down', CHART_DOWN ], [ 'up', CHART_UP ] ].forEach(function(series) {
		const key = series[0];
		const color = series[1];
		let run = [];
		let last = 0;
		const flush = function() {
			if (run.length === 1)
				parts.push(svgNode('circle', { cx: run[0][0], cy: run[0][1], r: 2.5, fill: color }));
			else if (run.length > 1)
				parts.push(svgNode('polyline', {
					'class': 'odi-traffic-' + key,
					points: run.map(function(p) { return p.join(','); }).join(' '),
					fill: 'none',
					stroke: color,
					'stroke-width': 2,
					'stroke-linejoin': 'round'
				}));

			run = [];
		};

		samples.forEach(function(s) {
			if (s[key] === null || s.t - last > POLL_INTERVAL * 2500)
				flush();

			if (s[key] !== null) {
				run.push([ px(s.t), py(s[key]) ]);
				last = s.t;
			}
		});
		flush();
	});

	if (!samples.some(function(s) { return s.down !== null || s.up !== null; }))
		parts.push(text((x0 + x1) / 2, (y0 + y1) / 2, 'middle', _('No samples yet')));

	const key = function(color, label) {
		return E('span', { 'style': 'margin-right:1em; white-space:nowrap' }, [
			E('span', { 'style': 'display:inline-block; width:1.2em; height:3px; vertical-align:middle; margin-right:.4em; background:' + color }),
			label
		]);
	};

	return E('div', { 'style': 'margin-top:.8em; min-width:0; max-width:60em' }, [
		E('strong', {}, title),
		E('div', {}, [ key(CHART_DOWN, _('Downstream')), key(CHART_UP, _('Upstream')) ]),
		svgNode('svg', {
			viewBox: '0 0 ' + CHART.w + ' ' + CHART.h,
			role: 'img',
			'aria-label': title,
			style: 'display:block; width:100%; height:auto'
		}, parts)
	]);
}

function trafficCard(m) {
	const pon = m.traffic.pon;
	const rows = m.traffic.flows.slice().sort(function(a, b) {
		if (a.dir !== b.dir)
			return a.dir === 'ds' ? -1 : 1;

		return (a.gem || 0) - (b.gem || 0);
	});
	const has = pon.inBps !== null || pon.outBps !== null;

	const table = E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, [
			_('Direction'), _('GEM'), _('VLAN'), _('Now'), _('Frames'), _('Bytes')
		].map(function(h) { return E('th', { 'class': 'th' }, h); }))
	].concat(rows.map(function(f) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left' }, f.dir === 'ds' ? _('Down') : _('Up')),
			E('td', { 'class': 'td left' }, f.gem === null ? '-' : 'GEM ' + f.gem),
			E('td', { 'class': 'td left' }, f.vlan === null ? '-' : 'VLAN ' + f.vlan),
			E('td', { 'class': 'td left' }, fmtRate(f.bps)),
			E('td', { 'class': 'td left' }, f.frames === null ? '-' : String(f.frames)),
			E('td', { 'class': 'td left' }, fmtBytes(f.bytes))
		]);
	})));

	return card(_('Service traffic'), E('div', {}, [
		E('p', { 'class': 'cbi-section-descr' },
			_('Counted on the XPON switch ports: port 2 is the PON, port 0 the host SFP port. These counters include frames forwarded in hardware past the CPU; the eth0.2 counters are management only.')),
		has ? E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:1em' }, [
			E('div', { 'style': 'flex:1 1 14em' }, [
				E('div', { 'style': 'font-size:1.4em; font-weight:bold' }, '↓ ' + fmtRate(pon.inBps)),
				E('div', {}, _('%s of %s shared down').format(pctText(pon.inPct), gbit(m.ponDown))),
				usageBar(pon.inPct, COLOR.ok)
			]),
			E('div', { 'style': 'flex:1 1 14em' }, [
				E('div', { 'style': 'font-size:1.4em; font-weight:bold' }, '↑ ' + fmtRate(pon.outBps)),
				E('div', {}, _('%s of %s shared up').format(pctText(pon.outPct), gbit(m.ponUp))),
				usageBar(pon.outPct, COLOR.warn)
			])
		]) : E('div', { 'class': 'alert-message warning' }, _('No service counters reported yet.')),
		rows.length ? table : E('p', { 'class': 'cbi-section-descr' }, _('No per-GEM counters reported.')),
		trafficChart(),
		E('small', {}, _('The PON line rate is shared by every ONU on the fibre; these figures are this ONU’s own traffic, not the whole line.'))
	]), 'flex-basis:100%;');
}

/* ---------- the stick panel ---------- */

function stickCard(m) {
	const gponColor = m.o === null ? COLOR.unknown : (m.o === 5 ? COLOR.ok : COLOR.warn);
	const cpuColor = m.cpu !== null ? COLOR.ok : COLOR.unknown;
	const memColor = m.memAvail !== null ? COLOR.ok : COLOR.unknown;
	const switchColor = (m.traffic.pon.inBps !== null || m.traffic.pon.outBps !== null ||
		m.traffic.pon.inOctets !== null || m.traffic.pon.outOctets !== null) ? COLOR.ok : COLOR.unknown;

	let laneColor = COLOR.unknown;

	if (m.lane !== null)
		laneColor = (m.link === 0 || m.laneRunning === null) ? COLOR.warn : COLOR.ok;

	let routerColor = COLOR.unknown;

	if (m.link !== null)
		routerColor = m.link === 1 ? COLOR.ok : COLOR.bad;

	const laneText = m.lane !== null ? (LANE_LABELS[m.lane] || m.lane) : '-';
	let laneNote = '';

	if (m.lane !== null)
		laneNote = m.laneRunning !== null ? _('running') : _('configured, not confirmed running');

	/* The Fibre block takes the colour of its worse direction. */
	const rxColor = lightColor(m.rx, RX_WINDOW);
	const txColor = lightColor(m.tx, TX_WINDOW);
	const fibreColor = [ COLOR.warn, COLOR.unknown, COLOR.ok ].filter(function(c) {
		return c === rxColor || c === txColor;
	})[0];

	const fibre = tile(_('Fibre'), fibreColor, [
		lightRow('↓', _('Light in'), m.rx, RX_WINDOW, _('Service down %s').format(fmtRate(m.traffic.pon.inBps))),
		lightRow('↑', _('Light out'), m.tx, TX_WINDOW, _('Service up %s').format(fmtRate(m.traffic.pon.outBps))),
		E('small', {}, _('Rates are PON switch counters'))
	]);

	const optics = tile(_('Optics'), txColor, [
		_('TX laser %s').format(fixed(m.tx, 1, 'dBm')),
		_('Module temp %s').format(fixed(m.temp, 1, '°C')),
		_('Downstream %s').format('1490 nm'),
		_('Upstream %s').format('1310 nm')
	]);

	const soc = E('div', {
		'style': 'border:2px dashed rgba(128,128,128,.7); border-radius:8px; padding:.5em; min-width:0'
	}, [
		E('div', { 'style': 'font-weight:bold; margin-bottom:.4em' }, _('SoC')),
		E('div', { 'style': 'display:grid; grid-template-columns:repeat(auto-fit,minmax(9em,1fr)); gap:.5em' }, [
			tile(_('CPU'), cpuColor, [
				_('CPU busy %s').format(m.cpu === null ? '-' : m.cpu.toFixed(0) + ' %')
			]),
			tile(_('Memory'), memColor, [
				_('Memory free %s of %s MiB').format(fmtMiB(m.memAvail), fmtMiB(m.memTotal))
			]),
			tile(_('XPON'), gponColor, [
				modeBadge(m),
				lineRates(m),
				E('small', {}, _('PON line rate, shared')),
				oLabel(m.o),
				_('ONU-ID %s').format(str(m.onu))
			]),
			tile(_('Switch'), switchColor, [
				_('Down %s').format(fmtRate(m.traffic.pon.inBps)),
				_('Up %s').format(fmtRate(m.traffic.pon.outBps)),
				E('small', {}, _('service traffic'))
			])
		])
	]);

	return E('div', {}, [
		statusStrip(m),
		card(_('The stick'), E('div', {
			'style': 'display:flex; flex-wrap:wrap; align-items:stretch; gap:.6em .3em'
		}, [
			column('12em', fibre),
			connector(),
			column('10em', optics),
			connector(),
			column('20em', soc),
			connector(),
			column('9em', tile(_('Host lane'), laneColor, [
				laneText,
				E('small', {}, laneNote)
			])),
			connector(),
			column('9em', tile(_('Router'), routerColor, [
				m.link === null ? '-' : (m.link === 1 ? _('Link up') : _('Link down')),
				E('small', {}, _('host port, odi_switch'))
			]))
		]))
	]);
}

/* ---------- power cards ---------- */

function powerBar(v, win, scale) {
	const span = scale[1] - scale[0];

	function at(x) {
		return Math.max(0, Math.min(100, (x - scale[0]) / span * 100));
	}

	const children = [
		E('div', {
			'style': 'position:absolute; top:0; bottom:0; left:' + at(win[0]) + '%; width:' +
				(at(win[1]) - at(win[0])) + '%; background:rgba(58,157,58,.45)'
		})
	];

	if (v !== null)
		children.push(E('div', {
			'style': 'position:absolute; top:-4px; bottom:-4px; width:3px; border-radius:2px; left:calc(' +
				at(v) + '% - 1px); background:' + (inWindow(v, win) ? COLOR.ok : COLOR.bad)
		}));

	return E('div', {
		'style': 'position:relative; height:12px; border-radius:3px; background:rgba(128,128,128,.25); margin:.9em 0 .3em'
	}, children);
}

function powerCard(kind, v) {
	const isRx = kind === 'rx';
	const win = isRx ? RX_WINDOW : TX_WINDOW;
	const scale = isRx ? RX_SCALE : TX_SCALE;
	const ok = inWindow(v, win);
	const color = v === null ? COLOR.unknown : (ok ? COLOR.ok : COLOR.bad);

	let status = _('No reading');
	let statusClass = 'notice';
	let margins = [];

	if (v !== null) {
		if (ok) {
			status = _('In window');
			statusClass = 'success';
		}
		else if (v > win[1]) {
			status = isRx ? _('Overload') : _('Above window');
			statusClass = 'danger';
		}
		else {
			status = isRx ? _('Below window (low light)') : _('Below window');
			statusClass = 'danger';
		}

		if (isRx) {
			const toOverload = win[1] - v;

			margins = [
				toOverload >= 0
					? _('Margin to overload: %s').format(toOverload.toFixed(1) + ' dB')
					: _('Overloaded by %s').format((-toOverload).toFixed(1) + ' dB'),
				_('Margin above the %s dBm floor: %s').format(win[0].toFixed(1), (v - win[0]).toFixed(1) + ' dB')
			];
		}
		else {
			margins = [
				_('Headroom to the %s dBm upper limit: %s').format(win[1].toFixed(1), (win[1] - v).toFixed(1) + ' dB'),
				_('Above the %s dBm floor by %s').format(win[0].toFixed(1), (v - win[0]).toFixed(1) + ' dB')
			];
		}
	}

	const body = E('div', {}, [
		E('div', { 'style': 'font-size:200%; font-weight:bold; color:' + color },
			v === null ? '-' : v.toFixed(1) + ' dBm'),
		E('div', { 'style': 'margin:.3em 0' }, E('span', { 'class': 'label ' + statusClass }, status)),
		powerBar(v, win, scale),
		E('div', { 'style': 'display:flex; justify-content:space-between; font-size:80%; opacity:.75' }, [
			E('span', {}, scale[0] + ' dBm'),
			E('span', {}, scale[1] + ' dBm')
		]),
		E('div', { 'style': 'margin-top:.6em; font-size:90%' }, [
			E('div', {}, _('Class B+ window %s to %s dBm').format(win[0].toFixed(1), win[1].toFixed(1))),
			E('div', {}, margins.map(function(t) { return E('div', {}, t); }))
		])
	]);

	return card(isRx ? _('Receive (downstream)') : _('Transmit (upstream)'), body);
}

/* ---------- registration ---------- */

function ladder(o) {
	return E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:.3em; margin:.4em 0 .8em' },
		O_STATES.map(function(s) {
			const cur = o === s.n;

			return E('div', {
				'style': 'flex:1 1 6em; text-align:center; padding:.35em .2em; border:1px solid rgba(128,128,128,.5); border-radius:4px; ' +
					(cur ? 'font-weight:bold; background:rgba(58,157,58,.4)' : 'opacity:.6')
			}, s.label);
		}));
}

/* One gate: state true (ok), false (missing) or null (no data). */
function gateList(m) {
	const rxState = (m.rx === null) ? null : inWindow(m.rx, RX_WINDOW);
	const inService = (m.o === null) ? null : (m.o === 5);
	let omciState = null;

	if (m.o !== null)
		omciState = (m.o !== 5) ? false : (m.mibSync === null ? null : true);

	let svcState = null;

	if (m.gem !== null || m.svc !== null)
		svcState = (m.gem || 0) > 0 && (m.svc || 0) > 0;

	let trafficState = null;

	if (m.traffic.pon.inOctets !== null || m.traffic.pon.outOctets !== null)
		trafficState = ((m.traffic.pon.inOctets || 0) + (m.traffic.pon.outOctets || 0)) > 0;

	return [
		{
			name: _('Light'),
			state: rxState,
			failText: m.rx !== null && m.rx > RX_WINDOW[1] ? _('Overload') : _('Out of window'),
			detail: m.rx === null ? '-' : _('Receive %s (window %s to %s)').format(
				fixed(m.rx, 1, 'dBm'), RX_WINDOW[0].toFixed(1), RX_WINDOW[1].toFixed(1))
		},
		{
			name: _('Registered'),
			state: inService,
			failText: _('Not in service'),
			detail: _('State %s, ONU-ID %s').format(oLabel(m.o), str(m.onu))
		},
		{
			name: _('OMCI with the OLT'),
			state: omciState,
			failText: _('Waiting for O5'),
			detail: _('MIB data sync %s. OLT resets in the last 10 min: not reported by omcli.').format(str(m.mibSync)) +
				(m.reregister ? ' ' + _('Re-register: %s').format(m.reregister) : '')
		},
		{
			name: _('Services set up'),
			state: svcState,
			failText: _('Not provisioned'),
			detail: _('GEM ports %s, services %s, T-CONTs %s').format(str(m.gem), str(m.svc), str(m.tconts))
		},
		{
			name: _('Traffic'),
			state: trafficState,
			failText: _('No traffic'),
			detail: _('In %s, out %s (PON switch counters, since boot)').format(
				fmtBytes(m.traffic.pon.inOctets), fmtBytes(m.traffic.pon.outOctets))
		}
	];
}

function verdict(gates, o) {
	const failed = gates.filter(function(g) { return g.state === false; }).map(function(g) { return g.name; });
	const unknown = gates.filter(function(g) { return g.state === null; }).map(function(g) { return g.name; });

	if (failed.length === 0 && unknown.length === 0)
		return _('Operational. The line is registered, provisioned and carrying traffic.');

	if (failed.length === 0 && unknown.length === gates.length)
		return _('No PON status reported yet (is odi_gpon loaded and omcli running?).');

	let text;

	if (failed.length === 0)
		text = _('Not confirmed yet. No data for: %s.').format(unknown.join(', '));
	else {
		text = _('Not operational. Missing: %s.').format(failed.join(', '));

		if (unknown.length)
			text += ' ' + _('No data for: %s.').format(unknown.join(', '));
	}

	if (o === 1 || o === 2)
		text = _('PON is down (%s).').format(oLabel(o)) + ' ' + text;

	return text;
}

function registrationCard(m) {
	const gates = gateList(m);
	const rows = gates.map(function(g) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'width:24%' }, g.name),
			E('td', { 'class': 'td left', 'style': 'width:16%' }, badge(g.state, g.failText)),
			E('td', { 'class': 'td left' }, g.detail)
		]);
	});

	return card(_('Registration'), E('div', {}, [
		ladder(m.o),
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Gate')),
				E('th', { 'class': 'th' }, _('Check')),
				E('th', { 'class': 'th' }, _('Detail'))
			])
		].concat(rows)),
		E('p', { 'style': 'margin:.8em 0 .3em; font-weight:bold' }, verdict(gates, m.o)),
		
		E('div', {}, [
			_('Line up: '),
			E('span', {}, m.o === 5 ? fmtDuration(m.inS) : '-')
		])
	]), 'flex-basis:100%;');
}

/* ---------- transceiver ---------- */

function alarmNodes(m) {
	if (!m.statusPresent)
		return E('p', { 'class': 'cbi-section-descr' }, _('No alarm data (odi_gpon status absent)'));

	const text = (typeof m.alarms === 'string') ? m.alarms : '';

	if (text === '')
		return E('span', { 'class': 'label success' }, _('All clear'));

	return E('ul', {}, text.split(', ').map(function(a) {
		return E('li', {}, a);
	}));
}

function transceiverCard(m) {
	return card(_('Transceiver'), E('div', {}, [
		E('div', { 'class': 'cbi-section-descr' },
			[ m.vendor, m.part ].filter(function(x) { return x !== '-'; }).join(' ') || '-'),
		pairsTable([
			[ _('Temperature'), fixed(m.temp, 1, '°C') ],
			[ _('Supply voltage'), fixed(m.volt, 2, 'V') ],
			[ _('Bias current'), fixed(m.bias, 1, 'mA') ],
			[ _('TX power'), fixed(m.tx, 2, 'dBm') ],
			[ _('RX power'), fixed(m.rx, 2, 'dBm') ]
		]),
		E('div', { 'style': 'margin-top:.6em' }, [
			E('strong', {}, _('Alarms') + ': '),
			alarmNodes(m)
		])
	]));
}

/* ---------- cable estimate (optical budget) ---------- */

function launchOf(m) {
	const typed = num(CABLE.launch);

	if (typed !== null)
		return { dbm: typed, source: _('measured value entered on this page') };

	if (m.ponTolDbm !== null)
		return { dbm: m.ponTolDbm, source: _('reported by the OLT') };

	return { dbm: null, source: _('not reported by the OLT; enter a measured launch value') };
}

/* loss and metres are null without an OLT launch or a receive reading. */
function cableEstimate(m) {
	const launch = launchOf(m);
	const loss = (launch.dbm === null || m.rx === null) ? null : launch.dbm - m.rx;
	const fibreDb = loss === null ? null : loss - CABLE.splitter;

	return {
		launch: launch,
		loss: loss,
		fibreDb: fibreDb,
		metres: fibreDb === null ? null : Math.max(0, fibreDb / CABLE.atten) * 1000,
		overBudgetDb: loss === null ? null : loss - GPON_BUDGET_DB,
		reachExceeded: fibreDb !== null && Math.max(0, fibreDb / CABLE.atten) * 1000 > GPON_REACH_M
	};
}

function fmtLength(metres) {
	if (metres === null)
		return '-';

	return _('%s m (%s cm)').format(
		metres.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
		Math.round(metres * 100).toLocaleString('en-US'));
}

function splitterLabel(db) {
	return db === 0 ? _('0 dB (unknown)') : _('%s dB').format(db.toFixed(1));
}

/* Built once per page, outside the polled containers, so typing and the
 * selects are not disturbed by the poll. update() only rewrites the result. */
function cableSection(onChange) {
	let last = null;
	const input = E('input', {
		'type': 'number', 'step': '0.1', 'class': 'cbi-input-text', 'style': 'width:7em',
		'placeholder': _('measured value')
	});
	const source = E('small', {});
	const out = E('div', {});

	function select(options, current) {
		return E('select', { 'class': 'cbi-input-select' }, options.map(function(o) {
			const attrs = { 'value': String(o.value) };

			if (o.value === current)
				attrs.selected = 'selected';

			return E('option', attrs, o.label);
		}));
	}

	const splitter = select(SPLITTER_DB.map(function(db) {
		return { value: db, label: splitterLabel(db) };
	}), CABLE.splitter);
	const atten = select(ATTENUATION.map(function(a) {
		return { value: a.db, label: a.label };
	}), CABLE.atten);

	function paint() {
		if (!last)
			return;

		const est = cableEstimate(last);

		if (CABLE.launch === null && est.launch.dbm !== null && document.activeElement !== input)
			input.value = est.launch.dbm.toFixed(1);

		dom.content(source, ' ' + est.launch.source);

		const nodes = [];

		if (est.loss === null) {
			if (last.rx === null) {
				nodes.push(E('div', { 'class': 'alert-message warning' },
					_('No receive power reading, so path loss and cable length cannot be calculated.')));
			}
			else {
				nodes.push(E('div', { 'class': 'alert-message warning' }, [
					E('strong', {}, _('OLT launch not reported. ')),
					_('The OLT must report its launch power, or you must enter a measured value, before path loss or cable length can be calculated. A nominal +3.0 dBm assumption is not a measurement and is no longer used.')
				]));
				nodes.push(E('div', {}, _('RX: %s').format(fixed(last.rx, 2, 'dBm'))));
			}

			dom.content(out, nodes);
			return;
		}

		nodes.push(E('div', {}, _('Path loss: %s (OLT launch %s − RX %s)').format(
			fixed(est.loss, 2, 'dB'), fixed(est.launch.dbm, 2, 'dBm'), fixed(last.rx, 2, 'dBm'))));

		const over = est.overBudgetDb !== null && est.overBudgetDb > 0;

		if (over) {
			nodes.push(E('div', { 'class': 'alert-message warning' }, [
				E('strong', {}, _('Optical budget exceeded — the length estimate is not meaningful. ')),
				_('The path loss is %s against the Class B+ budget of %s dB (20 km, 1:32). The raw division at %s dB/km and %s splitter gives %s, but that is an upper bound built on an unreported OLT launch and an unknown splitter, not a cable length. RX is already below the Class B+ floor; fix the connector, splice, splitter or OLT launch instead of reading the length.').format(
					fixed(est.loss, 2, 'dB'), GPON_BUDGET_DB.toFixed(1), CABLE.atten,
					splitterLabel(CABLE.splitter), fmtLength(est.metres))
			]));
		}
		else {
			nodes.push(E('div', { 'class': 'odi-cable-length', 'style': 'font-size:160%; font-weight:bold; margin:.3em 0' },
				fmtLength(est.metres)));
			nodes.push(E('div', {}, _('Estimated cable length, with %s splitter loss at %s dB/km').format(
				splitterLabel(CABLE.splitter), CABLE.atten)));
		}

		if (est.metres === null)
			nodes.push(E('div', {}, _('No receive power reading, so no estimate.')));
		else if (est.fibreDb < 0)
			nodes.push(E('div', {}, _('The splitter loss exceeds the path loss: check the launch power and splitter.')));
		else {
			if (CABLE.splitter === 0)
				nodes.push(E('div', {}, _('Splitter loss is unknown (0 dB): all loss is counted as fibre, which overstates the length.')));
			if (est.reachExceeded)
				nodes.push(E('div', {}, _('Beyond the typical 20 km Class B+ reach: much of this loss is probably not fibre.')));

			const head = [ _('Splitter'), _('Raw length'), _('Class B+ reach') ];
			const rows = SPLITTER_DB.map(function(db) {
				const len = Math.max(0, (est.launch.dbm - last.rx - db) / CABLE.atten) * 1000;

				return E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left' }, splitterLabel(db)),
					E('td', { 'class': 'td left' }, fmtLength(len)),
					E('td', { 'class': 'td left' }, len > GPON_REACH_M ? _('beyond 20 km') : _('within 20 km'))
				]);
			});

			nodes.push(E('h4', {}, _('Raw length by splitter assumption')));
			nodes.push(E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, head.map(function(h) { return E('th', { 'class': 'th' }, h); }))
			].concat(rows)));
		}

		dom.content(out, nodes);
	}

	function changed() {
		paint();
		onChange();
	}

	input.addEventListener('input', function() {
		CABLE.launch = input.value === '' ? null : input.value;
		changed();
	});
	splitter.addEventListener('change', function() {
		CABLE.splitter = Number(splitter.value);
		changed();
	});
	atten.addEventListener('change', function() {
		CABLE.atten = Number(atten.value);
		changed();
	});

	if (CABLE.launch !== null)
		input.value = CABLE.launch;

	function field(label, nodes) {
		return E('label', { 'style': 'display:block; margin:.3em 0' }, [
			E('span', { 'style': 'display:inline-block; min-width:11em' }, label)
		].concat(nodes));
	}

	const node = card(_('Cable estimate'), E('div', {}, [
		E('div', { 'class': 'alert-message warning' }, [
			E('strong', {}, _('Optical estimate only, not an exact cable length. ')),
			_('Class B+ is a 28 dB budget over 20 km with a 1:32 splitter. Splitters, connectors, splices, the uncertainty of the OLT launch power and the 0.01 dB DDM resolution (about 40 m per 0.01 dB at 0.25 dB/km) dominate the result, and the module reading itself can be off by far more than one step. Use it to spot extra loss, not as a distance measurement.')
		]),
		field(_('OLT launch (dBm)'), [ input, source ]),
		field(_('Splitter loss'), [ splitter ]),
		field(_('Fibre attenuation'), [ atten ]),
		out,
		E('small', {}, _('These inputs stay in this browser page; nothing is written to the stick.'))
	]));

	return {
		node: node,
		update: function(m) {
			last = m;
			node.style.display = m ? '' : 'none';
			paint();
		}
	};
}

/* ---------- PON link diagram ---------- */

function linkBox(title, color, rows) {
	return column('14em', tile(title, color, rows));
}

function linkArrow() {
	return E('div', {
		'aria-hidden': 'true',
		'style': 'flex:0 0 3em; align-self:center; text-align:center; font-weight:bold; line-height:1.2'
	}, [
		E('div', {}, '↓ ─▶'),
		E('div', {}, '◀─ ↑')
	]);
}

/* One block per item. The blocks count objects, not bandwidth. */
function allocRow(title, count, ids) {
	const blocks = [];

	for (let i = 0; i < Math.min(count || 0, 32); i++) {
		blocks.push(E('span', {
			'style': 'display:inline-block; min-width:1em; height:1.4em; line-height:1.4em; padding:0 ' + (ids ? '.4em' : '0') +
				'; margin:0 .2em .2em 0; text-align:center; border-radius:3px; background:rgba(58,157,58,.4)'
		}, ids ? ids[i] : ' '));
	}

	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'style': 'width:24%' }, title),
		E('td', { 'class': 'td left', 'style': 'width:10%' }, str(count)),
		E('td', { 'class': 'td left' }, blocks)
	]);
}

function linkCard(m) {
	const est = cableEstimate(m);
	const onuColor = m.o === null ? COLOR.unknown : (m.o === 5 ? COLOR.ok : COLOR.warn);
	const allocs = m.allocIds.length ? m.allocIds : null;

	const olt = [
		modeBadge(m),
		_('Down %s Gbit/s, shared').format(gbit(m.ponDown)),
		_('Up %s Gbit/s, shared').format(gbit(m.ponUp)),
		_('Launch %s').format(m.ponTolDbm === null ? _('not reported') : fixed(m.ponTolDbm, 2, 'dBm'))
	];

	if (m.ponIdText)
		olt.push(_('PON ID %s').format(m.ponIdText));

	const children = [
		E('div', { 'style': 'display:flex; flex-wrap:wrap; align-items:stretch; gap:.6em .3em' }, [
			linkBox(_('OLT'), PON_MODES[m.ponMode].color, olt),
			linkArrow(),
			linkBox(_('Fibre / splitter'), lightColor(m.rx, RX_WINDOW), [
				(est.loss === null)
					? _('Path loss not available: OLT launch not reported')
					: _('Path loss %s').format(fixed(est.loss, 2, 'dB')),
				(est.loss === null)
					? _('Length not available until the OLT launch is known')
					: (est.overBudgetDb !== null && est.overBudgetDb > 0)
						? _('Length not meaningful: path loss %s is above the Class B+ %s dB budget').format(
							fixed(est.loss, 2, 'dB'), GPON_BUDGET_DB.toFixed(1))
						: _('Estimated length %s').format(fmtLength(est.metres)),
				E('small', {}, est.launch.dbm === null
					? _('OLT launch not reported; splitter %s. See Cable estimate.').format(splitterLabel(CABLE.splitter))
					: _('Launch %s, %s; splitter %s. See Cable estimate.').format(
						fixed(est.launch.dbm, 1, 'dBm'), est.launch.source, splitterLabel(CABLE.splitter)))
			]),
			linkArrow(),
			linkBox(_('This ONU'), onuColor, [
				_('%s · ONU-ID %s').format(oLabel(m.o), str(m.onu)),
				_('Alloc IDs %s').format(allocs ? allocs.join(', ') : '-'),
				_('T-CONTs %s · GEM ports %s · services %s').format(str(m.tconts), str(m.gem), str(m.svc)),
				_('Own rate now: down %s, up %s').format(fmtRate(m.traffic.pon.inBps), fmtRate(m.traffic.pon.outBps)),
				E('small', {}, _('Own rates are the PON switch counters, not the management eth0.2 counters.'))
			])
		]),
		E('p', { 'class': 'cbi-section-descr', 'style': 'margin-top:.6em' },
			_('The PON line rate is shared by every ONU on this fibre. Other ONUs and the split ratio are not visible from here; the OLT and its dynamic bandwidth allocation (DBA) control each share.') +
			(m.ponModeSource ? ' ' + _('Mode source: %s.').format(m.ponModeSource) : ''))
	];

	if (m.ponMode === 'EPON')
		children.push(E('p', { 'class': 'cbi-section-descr' },
			_('EPON mode: O-states, Alloc IDs, T-CONTs and GEM ports are GPON terms; values read from the GPON driver may be absent or stale.')));

	children.push(E('h4', {}, _('This ONU’s allocations')));
	children.push(E('table', { 'class': 'table' }, [
		allocRow(_('Alloc IDs'), allocs ? allocs.length : null, allocs),
		allocRow(_('T-CONTs'), m.tconts),
		allocRow(_('GEM ports'), m.gem),
		allocRow(_('Services'), m.svc)
	]));
	children.push(E('small', {}, _('Blocks count entries; they do not show bandwidth.')));

	return card(_('PON link'), E('div', {}, children), 'flex-basis:100%;');
}

/* ---------- the detailed tables (from the earlier status page) ---------- */

function pairsOf(obj, labels, skip) {
	return Object.keys(obj || {}).filter(function(k) {
		return !(skip && skip.indexOf(k) >= 0);
	}).map(function(k) {
		return [ (labels && labels[k]) || k, obj[k] ];
	});
}

function pairsTable(pairs) {
	const rows = pairs.map(function(p) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'width:40%' }, p[0]),
			E('td', { 'class': 'td left' }, fmt(p[1]))
		]);
	});

	if (!rows.length)
		rows.push(E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td left' }, _('No data'))
		]));

	return E('table', { 'class': 'table' }, rows);
}

/* Table from row objects; columns are the union of keys in first-seen order. */
function tableOf(rows, emptyText) {
	if (!rows.length)
		return E('p', { 'class': 'cbi-section-descr' }, emptyText || _('No data'));

	const cols = [];

	rows.forEach(function(r) {
		Object.keys(r).forEach(function(k) {
			if (cols.indexOf(k) < 0)
				cols.push(k);
		});
	});

	return E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, cols.map(function(c) {
			return E('th', { 'class': 'th' }, c);
		}))
	].concat(rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, cols.map(function(c) {
			return E('td', { 'class': 'td left' }, fmt(r[c]));
		}));
	})));
}

/* Parses "name=value" tokens; commas and whitespace end a value. */
function parsePairs(line) {
	const out = {};
	const re = /([A-Za-z0-9_.\-]+)=([^\s,;]+)/g;
	let m;

	while ((m = re.exec(line)) !== null)
		out[m[1].toLowerCase()] = m[2].replace(/[)\]]+$/, '');

	return out;
}

/* Accepts out_tag=VID:PRI or out_tag=VID/PRI as well as separate keys. */
function splitOutTag(pairs, line) {
	const m = line.match(/out_tag\s*\(pri\s+([^,]+),\s*vid\s+([^)]+)\)/);
	if (m) {
		pairs.out_tag_pri = m[1].trim();
		pairs.out_tag_vid = m[2].trim();
	}
	if (pairs.out_tag !== undefined) {
		const parts = pairs.out_tag.split(/[:\/]/);

		if (parts.length === 2) {
			if (pairs.out_tag_vid === undefined)
				pairs.out_tag_vid = parts[0];

			if (pairs.out_tag_pri === undefined)
				pairs.out_tag_pri = parts[1];
		}
	}

	return pairs;
}

function parseProvision(text) {
	const groups = { tcont: [], gem: [], vlan: [], other: [] };

	lines(text).forEach(function(line) {
		const kind = (line.split(/[\s,]+/)[0] || '').toLowerCase();
		const pairs = parsePairs(line);

		/* The last line repeats the counts already in the provision summary. */
		if (kind === 'summary')
			return;

		if ((kind === 'tcont' || kind === 'gem' || kind === 'vlan') && Object.keys(pairs).length)
			groups[kind].push(pairs);
		else
			groups.other.push(line);
	});

	return groups;
}

/* A service may wrap: "SERVID n:" starts the row and the indented
 * out_tag/rule_gen line continues it. Merge continuation lines into the
 * current row instead of emitting one partial row per line. */
function parseServices(text) {
	const rows = [];
	const raw = [];
	let cur = null;

	function blank() {
		const row = {};

		SERVICE_COLUMNS.forEach(function(col) { row[col.label] = '-'; });
		return row;
	}

	function merge(row, pairs) {
		let matched = false;

		SERVICE_COLUMNS.forEach(function(col) {
			col.keys.some(function(k) {
				if (pairs[k] !== undefined) {
					row[col.label] = pairs[k];
					matched = true;
					return true;
				}

				return false;
			});
		});

		return matched;
	}

	lines(text).forEach(function(line) {
		const pairs = splitOutTag(parsePairs(line), line);

		if (/^SERVID\s+\d+/i.test(line)) {
			cur = blank();
			rows.push(cur);
		}

		if (!cur) {
			/* Single-line row before any header (other omcli formats). */
			const row = blank();

			if (merge(row, pairs))
				rows.push(row);
			else if (!/^\d+\s+services?$/i.test(line))
				raw.push(line);

			return;
		}

		if (!merge(cur, pairs) && !/^\d+\s+services?$/i.test(line))
			raw.push(line);
	});

	return { rows: rows, raw: raw };
}

function opticsTable(optics) {
	if (!optics || typeof optics !== 'object')
		return E('p', { 'class': 'cbi-section-descr' }, _('Optics data not reported by odi-status'));

	return pairsTable(OPTICS_FIELDS.map(function(f) {
		let v = '-';

		f[0].some(function(k) {
			if (optics[k] !== undefined && optics[k] !== null && optics[k] !== '') {
				v = optics[k];
				return true;
			}

			return false;
		});

		return [ f[1], v ];
	}));
}

function detailSections(d) {
	const gpon = d.gpon || {};
	const prov = parseProvision(d.provision_text);
	const svc = parseServices(d.services);

	const nodes = [
		section(_('ONU'), pairsTable([
			[ _('ONU state'), gpon.state ],
			[ _('XPON serial'), gpon.serial || gpon.sn ],
			[ _('ONU ID'), gpon.onu_id ],
			[ _('Alloc IDs'), gpon.alloc_ids ],
			[ _('Encrypted ports'), gpon.enc_ports ],
			[ _('Laser'), gpon.laser ]
		])),
		section(_('Optics'), opticsTable(gpon.optics)),
		section(_('Alarms'), (gpon.alarm_status_text
			? preBlock(String(gpon.alarm_status_text))
			: E('p', { 'class': 'cbi-section-descr' }, _('No alarm text reported')))),
		section(_('OMCI state'), E('div', {}, [
			d.state ? preBlock(String(d.state)) : E('p', { 'class': 'cbi-section-descr' }, _('No OMCI state reported')),
			E('p', { 'class': 'cbi-section-descr' },
				_('omcli may show the serial cached at registration; the XPON serial above is authoritative.'))
		])),
		section(_('ONU state text'), gpon.onu_state_text
			? preBlock(String(gpon.onu_state_text))
			: E('p', { 'class': 'cbi-section-descr' }, _('No ONU state text reported'))),
		section(_('XPON driver'), pairsTable(pairsOf(gpon, null, GPON_HANDLED))),
		section(_('OMCI counters'), pairsTable(pairsOf(d.omci))),
		section(_('Provision summary'), pairsTable(pairsOf(d.provision, PROVISION_LABELS))),
		section(_('T-CONTs'), tableOf(prov.tcont, _('No T-CONT lines in provision output'))),
		section(_('GEM ports'), tableOf(prov.gem, _('No GEM port lines in provision output'))),
		section(_('VLANs'), tableOf(prov.vlan, _('No VLAN lines in provision output'))),
		section(_('Services'), E('div', {}, [
			tableOf(svc.rows, _('No service rows parsed')),
			svc.raw.length ? preBlock(svc.raw.join('\n')) : ''
		]))
	];

	if (prov.other.length)
		nodes.push(section(_('Unparsed provision lines'), preBlock(prov.other.join('\n'))));

	return nodes;
}

/* ---------- model: one object with the numbers the cards read ---------- */

function model(d) {
	const gpon = d.gpon || {};
	const opt = gpon.optics || {};
	const sys = d.sys || {};
	const net = d.net || {};
	/* Host-port counters: odi-oss names the per-port netdev eth0.2; the DSA
	 * image names it sfp and bridges it as br0. Keep the old key as fallback. */
	const eth = net['sfp'] || net['eth0.2'] || net['br0'] || {};
	const host = d.host || {};
	const prov = d.provision || {};
	const omci = d.omci || {};
	const traffic = d.traffic || {};
	const tpon = traffic.pon || {};
	const tuni = traffic.uni || {};
	const vlanText = String(d.vlan || '');
	const vlanMode = (vlanText.match(/vlan mode\s+([0-9]+)/i) || [])[1] || null;
	const vlanVid = (vlanText.match(/vlan vid\s+([0-9]+)/i) || [])[1] || null;

	const flows = Array.isArray(traffic.flows) ? traffic.flows.map(function(f) {
		return {
			dir: f.dir === 'us' ? 'us' : 'ds',
			gem: num(f.gem),
			vlan: num(f.vlan),
			frames: num(f.frames),
			bytes: num(f.bytes),
			bps: num(f.bps),
			pps: num(f.pps)
		};
	}) : [];

	const services = Array.isArray(traffic.services) ? traffic.services.map(function(s) {
		return {
			id: num(s.id),
			vlan: num(s.vlan),
			usGem: num(s.us_gem),
			dsGem: num(s.ds_gem),
			state: s.state || null
		};
	}) : [];

	const ponMode = Object.prototype.hasOwnProperty.call(PON_MODES, gpon.pon_mode) ? gpon.pon_mode : 'unknown';
	const ponDown = num(gpon.pon_down_mbps);
	const ponUp = num(gpon.pon_up_mbps);

	return {
		ponMode: ponMode,
		ponModeSource: gpon.pon_mode_source || null,
		ponDown: ponDown !== null ? ponDown : PON_MODES[ponMode].down,
		ponUp: ponUp !== null ? ponUp : PON_MODES[ponMode].up,
		ponTolDbm: num(gpon.pon_tol_dbm),
		ponIdText: gpon.pon_id_text || null,
		allocIds: String(gpon.alloc_ids || '').split(/[\s,]+/).filter(function(x) { return x !== ''; }),
		o: num(gpon.o_state),
		inS: num(gpon.in_state_s),
		onu: gpon.onu_id || null,
		statusPresent: gpon.status_present === true,
		alarms: gpon.alarms,
		rx: num(opt.rx_dbm),
		tx: num(opt.tx_dbm),
		temp: num(opt.temp_c),
		volt: num(opt.volt_v),
		bias: num(opt.bias_ma),
		vendor: opt.vendor_name || '-',
		part: opt.part_number || '-',
		cpu: num(sys.cpu_busy_pct),
		memTotal: num(sys.mem_total_kib),
		memAvail: num(sys.mem_avail_kib),
		eth: {
			rxBytes: num(eth.rx_bytes),
			txBytes: num(eth.tx_bytes),
			rxBps: num(eth.rx_bps),
			txBps: num(eth.tx_bps)
		},
		traffic: {
			sampleS: num(traffic.sample_s),
			pon: {
				inOctets: num(tpon.in_octets),
				outOctets: num(tpon.out_octets),
				inBps: num(tpon.in_bps),
				outBps: num(tpon.out_bps),
				inPct: num(tpon.in_pct),
				outPct: num(tpon.out_pct)
			},
			uni: {
				inOctets: num(tuni.in_octets),
				outOctets: num(tuni.out_octets),
				inBps: num(tuni.in_bps),
				outBps: num(tuni.out_bps)
			},
			flows: flows,
			services: services
		},
		vlanMode: vlanMode,
		vlanVid: vlanVid,
		vlanText: vlanText,
		lane: host.lane_running || host.lane_setting || null,
		laneRunning: host.lane_running || null,
		link: num(host.link),
		gem: num(prov.gem_ports),
		svc: num(prov.services),
		tconts: num(prov.tconts),
		mibSync: num(prov.mib_data_sync) !== null ? num(prov.mib_data_sync) : (omci.mib_sync || null),
		reregister: omci.reregister || ''
	};
}

function fetchStatus() {
	return fs.exec('/usr/sbin/odi-status', [ 'summary' ]).then(function(res) {
		if (res.code !== 0)
			return { error: _('odi-status failed: ') + ((res.stderr || res.stdout || '').trim() || res.code) };

		try {
			return { data: JSON.parse(res.stdout || '{}') };
		}
		catch (e) {
			return { error: _('odi-status returned invalid JSON: ') + e.message };
		}
	}).catch(function(err) {
		return { error: _('odi-status is not available (is odi-tools installed?): ') + ((err && err.message) || err) };
	});
}

/* ---------- OMCI MIB dump parser ----------
 *
 * Ported from the odi-oss web OMCI parser. One parser for both shapes the daemon
 * prints: the odi-oss row form (`<class> <Name> <instance>` followed by
 * four-space `Attr <hex-bytes>` lines) and the vendor dump (`KEY: value`,
 * `XXXX` banners and `INDEX n` sub-tables, as ME 84 and ME 171 print them).
 * `# class N` markers are not part of a dump; parseTopologyDumps() splits on
 * them first.
 */

const TOPO_CLASSES = [ '262', '268', '266', '281', '130', '47', '45', '11', '329', '134', '84', '171' ];
const TOPO_ONU_MADE = { 262: true, 11: true, 329: true, 134: true };
const TOPO_COLUMNS = [ 'T-CONT', 'GEM port', 'Interworking', '802.1p mapper',
	'Bridge port', 'Bridge', 'Bridge port', 'UNI', 'VLAN tagging' ];
const TOPO_TP_TYPE = {
	1: { cls: '11', side: 'uni', text: 'Ethernet UNI' },
	4: { cls: '134', side: 'uni', text: 'IP host' },
	5: { cls: '266', side: 'ani', text: 'GEM IW TP' },
	6: { cls: '281', side: 'ani', text: 'multicast IW TP' },
	11: { cls: '329', side: 'uni', text: 'VEIP' }
};
const TOPO_ASSOC = { 0: '47', 1: '130', 2: '11', 3: '134', 5: '266', 6: '281', 10: '329' };
const TOPO_IW_OPT = { 0: 'circuit emulation', 1: 'MAC bridged', 5: '802.1p mapper', 6: 'downstream broadcast' };
const TOPO_DIR = { 1: 'upstream', 2: 'downstream', 3: 'both ways' };

const isBanner = (l) => /^X{3,}\s*$/.test(l);
const isRule = (l) => /^={3,}\s*$/.test(l);

/* Raw attribute bytes from the odi-oss dump, as the vendor dump would print
 * them: up to four bytes is a number; longer is a string if it reads as one
 * (NUL padding dropped), and hex otherwise. */
function hexValue(hex) {
	if (hex.length <= 8)
		return '0x' + hex;

	const t = hex.replace(/(00)+$/, '');
	if (!t)
		return '';

	let out = '';
	for (let i = 0; i < t.length; i += 2) {
		const c = parseInt(t.slice(i, i + 2), 16);
		if (c < 0x20 || c > 0x7e)
			return '0x' + hex;
		out += String.fromCharCode(c);
	}
	return out;
}

function omciLines(input) {
	if (Array.isArray(input))
		return input.map((l) => String(l).replace(/\r$/, ''));

	return String(input || '').split('\n').map((l) => l.replace(/\r$/, ''));
}

function parseOmci(input) {
	const lines = omciLines(input);
	const instances = [];
	let name = '';
	let cur = null;
	let group = null;
	let rows = null;
	let odi = false;

	const flush = (end) => {
		if (cur && (cur.attrs.length || cur.groups.length)) {
			cur.raw = lines.slice(cur.from, end).join('\n').trimEnd();
			instances.push(cur);
		}
		cur = null;
		group = null;
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		const hdr = /^(\d+) (\S+) (\d+)(\s+\(row truncated\))?\s*$/.exec(line);
		if (hdr) {
			flush(i);
			odi = true;
			name = hdr[2];
			cur = { id: '0x' + Number(hdr[3]).toString(16).padStart(4, '0'),
				attrs: [], groups: [], truncated: !!hdr[4], from: i };
			continue;
		}

		const cnt = /^(\d+) rows?\s*$/.exec(line);
		if (cnt) {
			flush(i);
			rows = Number(cnt[1]);
			continue;
		}

		if (odi && cur) {
			const a = /^ {4}(\S+)\s+([0-9a-fA-F]+)\s*$/.exec(line);
			if (a) {
				(group ? group.attrs : cur.attrs).push([ a[1], hexValue(a[2]) ]);
				continue;
			}
			if (/^ {4}(\S+)\s*$/.test(line)) {
				group = { label: line.trim(), attrs: [] };
				cur.groups.push(group);
				continue;
			}
			const g = /^ {6}\s*(\d+)\s+(.*)$/.exec(line);
			if (g && group) {
				group.attrs.push([ g[1], g[2] ]);
				continue;
			}
		}

		if (isBanner(line)) {
			const next = lines[i + 1];
			if (next && !isBanner(next) && !isRule(next) && isBanner(lines[i + 2] || '')) {
				name = next.trim();
				i += 2;
			}
			continue;
		}
		if (isRule(line)) {
			flush(i);
			continue;
		}

		const t = line.trim();
		if (!t || /^\(no rows\)$/i.test(t))
			continue;
		if (!cur) {
			cur = { id: '', attrs: [], groups: [], from: i };
			group = null;
		}

		if (/^\s/.test(line) && (group ? group.attrs.length : cur.attrs.length)) {
			const into = group ? group.attrs : cur.attrs;
			const last = into[into.length - 1];

			last[1] = last[1] ? last[1] + ' ' + t : t;
			continue;
		}

		const c = t.indexOf(':');
		if (c > 0) {
			const k = t.slice(0, c).trim();
			const v = t.slice(c + 1).trim();
			if (/^entity\s*id$/i.test(k))
				cur.id = v;
			(group ? group.attrs : cur.attrs).push([ k, v ]);
		}
		else {
			group = { label: t, attrs: [] };
			cur.groups.push(group);
		}
	}
	flush(lines.length);
	return { name, instances, rows };
}

/* Case-insensitive attribute lookup, top level only. */
function attr(inst, key) {
	const want = String(key).toLowerCase();
	for (const [ k, v ] of inst.attrs)
		if (k.toLowerCase() === want)
			return v;
	return null;
}

/* 0x0001, 0x601, 1, 01 (odi-oss hex) -> 1; anything else -> NaN. */
function topoNum(v) {
	const s = String(v === null || v === undefined ? '' : v).trim();
	if (/^0x[0-9a-f]+$/i.test(s))
		return parseInt(s, 16);
	if (/^\d+$/.test(s))
		return Number(s);
	return NaN;
}

const topoHex = (n) => '0x' + n.toString(16).padStart(4, '0');

/* The entity id of one parsed instance. The vendor dump prints it as an
 * attribute, the odi-oss dump in its header; parseOmci puts both in inst.id. */
function topoIdOf(inst) {
	const n = topoNum(inst.id || attr(inst, 'EntityID'));
	return Number.isNaN(n) ? null : n;
}

/* A pointer that names nothing. G.988 uses 0xffff; OLTs also leave 0 in
 * pointers they do not use. 0 counts as a pointer only when an entity 0 of
 * the target class exists. */
const topoIsNull = (n, exists) => Number.isNaN(n) || n === 0xffff || (n === 0 && !exists);

/* [0,1,2,3,5] -> 0-3, 5 */
function topoRanges(bits) {
	const out = [];
	for (let i = 0; i < bits.length; i++) {
		let j = i;
		while (j + 1 < bits.length && bits[j + 1] === bits[j] + 1)
			j++;
		out.push(j > i ? bits[i] + '\u2013' + bits[j] : String(bits[i]));
		i = j;
	}
	return out.join(', ');
}

/* ---------- ME 171 rule words ---------- */

const RULE_ETHERTYPES = { 1: 'IPv4', 2: 'PPPoE', 3: 'ARP', 4: 'IPv6', 5: '802.1X' };

function ruleFields(v) {
	const out = {};
	for (const part of String(v || '').split(',')) {
		const m = /^\s*(\S+)\s+(\S+)\s*$/.exec(part);
		if (m)
			out[m[1]] = m[2];
	}
	return out;
}

const ruleVid = (f) => (topoNum(f.VID) >= 0 && topoNum(f.VID) <= 4094 ? String(topoNum(f.VID)) : null);

function ruleTagText(f, any) {
	const vid = ruleVid(f);
	const pri = topoNum(f.PRI);
	return (vid === null ? any : 'VLAN ' + vid) + (pri >= 0 && pri <= 7 ? ' priority ' + pri : '');
}

function ruleMatch(r) {
	const fo = r['filter outer'] || {};
	const fi = r['filter inner'] || {};
	const op = topoNum(fo.PRI);
	const ip = topoNum(fi.PRI);
	let m;

	if (op === 15 && ip === 15)
		m = { what: 'untagged', tags: 0 };
	else if (op === 15 && ip === 14)
		m = { what: 'other tagged', tags: 1 };
	else if (op === 15 && ip >= 0 && ip <= 8)
		m = { what: ip === 8 && !ruleVid(fi) ? 'any tagged' : ruleTagText(fi, 'any VLAN'), tags: 1 };
	else if (op === 14 && ip === 14)
		m = { what: 'other double-tagged', tags: 2 };
	else if (op >= 0 && op <= 8 && ip >= 0 && ip <= 8)
		m = { what: op === 8 && ip === 8 && !ruleVid(fo) && !ruleVid(fi) ? 'any double-tagged'
			: ruleTagText(fo, 'any VLAN') + ' outside ' + ruleTagText(fi, 'any VLAN'), tags: 2 };
	else
		return null;

	const et = topoNum(fi.EthType);
	if (et > 0)
		m.what += ' (' + (RULE_ETHERTYPES[et] || 'ethertype code ' + et) + ')';
	return m;
}

function ruleAddedTag(t, fo, fi) {
	if (!(topoNum(t.PRI) >= 0 && topoNum(t.PRI) <= 10))
		return null;

	const v = topoNum(t.VID);
	const vid = v === 4096 ? ruleVid(fi) : v === 4097 ? ruleVid(fo) : v >= 0 && v <= 4094 ? String(v) : null;
	return vid === null ? 'a copy of its VLAN' : 'VLAN ' + vid;
}

function rulePriNote(t) {
	const p = topoNum(t.PRI);
	return p >= 0 && p <= 7 ? 'priority ' + p : p === 10 ? 'priority from DSCP' : '';
}

function ruleAction(r, m) {
	const fo = r['filter outer'] || {};
	const fi = r['filter inner'] || {};
	const to = r['treatment outer'] || {};
	const ti = r['treatment inner'] || {};
	const rm = topoNum(to.RemoveTags) || 0;

	if (rm === 3)
		return { text: 'dropped', pri: '' };

	const outer = ruleAddedTag(to, fo, fi);
	const inner = ruleAddedTag(ti, fo, fi);
	const added = [ outer, inner ].filter(Boolean);
	const kept = m.tags - Math.min(rm, m.tags);
	const pri = outer ? rulePriNote(to) : inner ? rulePriNote(ti) : '';
	let text;

	if (!added.length)
		text = kept === m.tags ? 'unchanged' : kept === 0 ? 'sent untagged' : 'outer tag removed';
	else if (kept === 0)
		text = added.join(' outside ');
	else
		text = 'adds ' + added.join(' outside ');

	return { text, pri };
}

/* One ME 171 row in a line, as this page reads it; null for a row it does
 * not read. */
function ruleWords(g) {
	const r = {};
	for (const [ k, v ] of g.attrs)
		r[k.toLowerCase()] = ruleFields(v);

	const m = ruleMatch(r);
	if (!m)
		return null;

	const act = ruleAction(r, m);
	return m.what + ' \u2192 ' + act.text + (act.pri ? ', ' + act.pri : '');
}

/* ---------- the graph, from the parsed dumps ---------- */

function buildGraph(dumps) {
	const nodes = new Map();
	const edges = [];
	const dangling = [];
	const notes = [];
	const rows = {};

	for (const cls of TOPO_CLASSES) {
		rows[cls] = new Map();
		for (const inst of (dumps[cls] && dumps[cls].instances) || []) {
			const id = topoIdOf(inst);
			if (id !== null)
				rows[cls].set(id, inst);
		}
	}

	const has = (cls, id) => rows[cls].has(id);
	const key = (cls, id) => cls + '/' + id;
	const val = (inst, name) => topoNum(attr(inst, name));

	const add = (cls, id, col, title, lines) => {
		const k = key(cls, id);
		if (!nodes.has(k))
			nodes.set(k, { key: k, cls, id, col, title, lines: lines || [],
				onu: !!TOPO_ONU_MADE[cls], used: false });
		return nodes.get(k);
	};
	const link = (fromCls, fromId, toCls, toId, label) =>
		edges.push({ from: key(fromCls, fromId), to: key(toCls, toId), label: label || '' });
	/* Follow one pointer: an edge when the target exists, a dangling record
	 * when it names an entity that does not, nothing when it is null. */
	const follow = (owner, what, ptr, cls, edge) => {
		if (topoIsNull(ptr, has(cls, 0)))
			return false;
		if (has(cls, ptr)) {
			edge();
			return true;
		}
		dangling.push({ from: owner, what, target: 'ME ' + cls + ' ' + topoHex(ptr) });
		return false;
	};

	for (const [ id, inst ] of rows['262']) {
		const alloc = val(inst, 'AllocID');
		/* 0x00ff and 0xffff mean "not assigned" in G.988. A T-CONT in use
		 * can still show it: the Alloc-ID also comes by PLOAM. */
		const unset = alloc === 0xff || alloc === 0xffff;
		add('262', id, 0, 'T-CONT ' + topoHex(id),
			[ unset ? 'Alloc-ID not set (' + topoHex(alloc) + ')' : 'Alloc-ID ' + alloc ]).spare = unset;
	}

	for (const [ id, inst ] of rows['268']) {
		const port = val(inst, 'PortID');
		const dir = val(inst, 'Direction');
		const n = add('268', id, 1, 'GEM ' + (Number.isNaN(port) ? '?' : port),
			[ topoHex(id) + ', ' + (TOPO_DIR[dir] || 'direction ' + dir) ]);
		follow(n.key, 'T-CONT pointer', val(inst, 'TcAdapterPtr'), '262',
			() => link('262', val(inst, 'TcAdapterPtr'), '268', id));
	}

	for (const cls of [ '266', '281' ]) {
		for (const [ id, inst ] of rows[cls]) {
			const opt = val(inst, 'IwOpt');
			const n = add(cls, id, 2, (cls === '281' ? 'Multicast IW ' : 'IW TP ') + topoHex(id),
				[ cls === '281' ? 'multicast' : (TOPO_IW_OPT[opt] || 'option ' + opt) ]);
			follow(n.key, 'GEM port pointer', val(inst, 'GemCtpPtr'), '268',
				() => link('268', val(inst, 'GemCtpPtr'), cls, id));
		}
	}

	for (const [ id, inst ] of rows['130']) {
		const n = add('130', id, 3, 'Mapper ' + topoHex(id), []);
		const by = new Map();      /* IW TP id -> the p-bits that reach it */
		for (let p = 0; p < 8; p++) {
			const ptr = val(inst, 'IwTpPtrPbit' + p);
			/* 0 is unset here whatever exists: omcid skips a p-bit pointer
			 * of 0 or 0xffff (apply_bridge.c). */
			if (Number.isNaN(ptr) || ptr === 0 || ptr === 0xffff)
				continue;
			if (!has('266', ptr)) {
				dangling.push({ from: n.key, what: 'p-bit ' + p, target: 'ME 266 ' + topoHex(ptr) });
				continue;
			}
			if (!by.has(ptr))
				by.set(ptr, []);
			by.get(ptr).push(p);
		}
		for (const [ iw, bits ] of by) {
			const label = 'p-bit' + (bits.length > 1 ? 's ' : ' ') + topoRanges(bits);
			n.lines.push(label + ' \u2192 IW ' + topoHex(iw));
			link('266', iw, '130', id, label);
		}
		if (!by.size)
			n.lines.push('no p-bit points anywhere');
	}

	for (const [ id ] of rows['45'])
		add('45', id, 5, 'Bridge ' + topoHex(id), []);

	for (const cls of [ '11', '329', '134' ]) {
		const name = { 11: 'Ethernet UNI', 329: 'VEIP', 134: 'IP host' }[cls];
		for (const [ id ] of rows[cls])
			add(cls, id, 7, name + ' ' + topoHex(id), []);
	}

	const quirk = [];
	for (const [ id, inst ] of rows['47']) {
		const type = val(inst, 'TPType');
		const ptr = val(inst, 'TPPointer');
		let target = TOPO_TP_TYPE[type] ? TOPO_TP_TYPE[type].cls : null;
		let to = ptr;
		const side = TOPO_TP_TYPE[type] ? TOPO_TP_TYPE[type].side : 'ani';
		let kind = TOPO_TP_TYPE[type] ? TOPO_TP_TYPE[type].text : 'TP type ' + type;

		/* TP type 3 is "802.1p mapper" in G.988, and some OLTs point it at
		 * the GEM IW TP instead. omcid takes the IW TP when one of that id
		 * exists, unless a mapper of the same id names a different IW TP,
		 * which makes it the mapper. Same rule here. */
		if (type === 3) {
			const mapper = rows['130'].get(ptr);
			let iw = has('266', ptr);
			if (iw && mapper) {
				for (let p = 0; p < 8; p++) {
					const t = val(mapper, 'IwTpPtrPbit' + p);
					if (t !== 0 && t !== 0xffff && t !== ptr)
						iw = false;
				}
			}
			target = iw ? '266' : '130';
			kind = '802.1p mapper';
			if (iw) {
				/* omcid then takes the p-bits from the mapper the IW TP names
				 * as its service profile, so that mapper is on the path. */
				const sp = val(rows['266'].get(ptr), 'ServProPtr');
				const via = has('130', sp) ? ', through mapper ' + topoHex(sp) : '';
				if (via) {
					target = '130';
					to = sp;
				}
				if (!(via && sp === ptr)) {
					kind = 'TP type 3, names IW TP ' + topoHex(ptr);
					quirk.push(topoHex(id) + ' \u2192 IW TP ' + topoHex(ptr) + via);
				}
			}
		}

		const n = add('47', id, side === 'uni' ? 6 : 4, 'Bridge port ' + topoHex(id), [ kind ]);
		n.side = side;

		/* omcid builds no service on an IW TP of interworking option 6, the
		 * downstream broadcast GEM. Still drawn, since frames do take it. */
		if (type === 5 && has('266', ptr) && val(rows['266'].get(ptr), 'IwOpt') === 6)
			n.lines.push('broadcast GEM: a flow, not a service');

		if (target) {
			if (side === 'uni')
				follow(n.key, 'TP pointer', to, target, () => link('47', id, target, to));
			else
				follow(n.key, 'TP pointer', to, target, () => link(target, to, '47', id));
		}
		else {
			n.lines.push('TP type ' + type + ' is not drawn');
		}

		const br = val(inst, 'BridgeIdPtr');
		if (side === 'uni')
			follow(n.key, 'bridge pointer', br, '45', () => link('45', br, '47', id));
		else
			follow(n.key, 'bridge pointer', br, '45', () => link('47', id, '45', br));
	}

	if (quirk.length)
		notes.push((quirk.length === 1 ? 'A bridge port has TP type 3 (802.1p mapper) but points'
			: quirk.length + ' bridge ports have TP type 3 (802.1p mapper) but point')
			+ ' at a GEM IW TP: ' + quirk.join('; ')
			+ '. omcid reads each as that IW TP, with the p-bits of the mapper the IW TP names, '
			+ 'and the picture follows omcid.');

	/* The VIDs a bridge port filters on (ME 84): what may pass, not which tag
	 * is added. That is ME 171, the column after the UNI. */
	for (const [ id, inst ] of rows['84']) {
		const n = nodes.get(key('47', id));
		const vids = inst.attrs.filter(([ k ]) => /^FilterTbl\[/i.test(k))
			.map(([ , v ]) => (/VID\s+(\d+)/.exec(v) || [])[1]).filter(Boolean);
		if (n && vids.length)
			n.lines.push('VLAN filter ' + vids.join(', '));
	}

	for (const [ id, inst ] of rows['171']) {
		/* The stock dump prints AssociatedMePoint after the rule table, so
		 * the parser files it under the last INDEX row. */
		const deep = (name) => attr(inst, name) ?? inst.groups.map((g) => attr(g, name)).find((v) => v != null);
		const type = topoNum(deep('AssociationType'));
		const cls = TOPO_ASSOC[type];
		const ptr = topoNum(deep('AssociatedMePoint'));
		const rules = inst.groups.filter((g) => /^INDEX\b/i.test(g.label));
		const n = add('171', id, 8, 'VLAN rules ' + topoHex(id), []);
		for (const g of rules)
			n.lines.push(ruleWords(g) || g.label + ': not read, see the MIB browser');
		if (!rules.length)
			n.lines.push('no rules');
		const ds = topoNum(deep('DsMode'));
		if (ds)
			n.lines.push('downstream mode ' + ds + ', not the reverse');
		if (cls)
			follow(n.key, 'associated ME pointer', ptr, cls, () => link(cls, ptr, '171', id));
		else
			n.lines.push('set on association type ' + type + ', not drawn');
	}

	if (rows['171'].size)
		notes.push('On a UNI or VEIP, the VLAN tagging column reads each rule for frames from your router towards the fibre. '
			+ 'Downstream the ONU applies the reverse, unless a box says otherwise. '
			+ 'The bridge ports show the ME 84 filter: which VLANs may pass, not which tag is added.');

	markUsed(nodes, edges);
	return { nodes, edges, dangling, notes };
}

/* In use: on a complete path from a GEM port to a UNI. Anything else the OLT
 * created is stored and carries nothing, which is worth seeing. A T-CONT
 * counts when a GEM port in use names it. */
function markUsed(nodes, edges) {
	const fwd = new Map();
	const back = new Map();
	for (const e of edges) {
		if (!fwd.has(e.from))
			fwd.set(e.from, []);
		fwd.get(e.from).push(e.to);
		if (!back.has(e.to))
			back.set(e.to, []);
		back.get(e.to).push(e.from);
	}
	const walk = (starts, next) => {
		const seen = new Set(starts);
		const todo = [ ...starts ];
		while (todo.length) {
			for (const k of next.get(todo.pop()) || []) {
				if (!seen.has(k)) {
					seen.add(k);
					todo.push(k);
				}
			}
		}
		return seen;
	};
	const all = [ ...nodes.values() ];
	const fromGem = walk(all.filter((n) => n.cls === '268').map((n) => n.key), fwd);
	const toUni = walk(all.filter((n) => n.col === 7).map((n) => n.key), back);
	for (const n of all)
		n.used = fromGem.has(n.key) && toUni.has(n.key);
	for (const e of edges) {
		const a = nodes.get(e.from);
		if (a && a.cls === '262' && nodes.get(e.to) && nodes.get(e.to).used)
			a.used = true;
	}
	/* A VLAN tagging table counts when the entity it is set on does. */
	for (const e of edges) {
		const b = nodes.get(e.to);
		if (b && b.cls === '171' && nodes.get(e.from))
			b.used = nodes.get(e.from).used;
	}
}

/* Every node a click on `k` concerns: what feeds it and what it feeds. */
function pathOf(k, edges) {
	const out = new Set([ k ]);
	for (const dir of [ 'from', 'to' ]) {
		const other = dir === 'from' ? 'to' : 'from';
		const todo = [ k ];
		const seen = new Set([ k ]);
		while (todo.length) {
			const cur = todo.pop();
			for (const e of edges) {
				if (e[other] === cur && !seen.has(e[dir])) {
					seen.add(e[dir]);
					todo.push(e[dir]);
					out.add(e[dir]);
				}
			}
		}
	}
	return out;
}

/* Split the backend's `lines` on its `# class N` markers. Each block is one
 * `omcli mib get` dump; parseOmci() handles the two dump shapes. */
function parseTopologyDumps(input) {
	const lines = omciLines(input);
	const dumps = {};
	const order = [];
	const skipped = [];
	let cur = null;
	let buf = [];

	function flush() {
		if (cur === null)
			return;
		dumps[cur] = parseOmci(buf);
		order.push(cur);
		cur = null;
		buf = [];
	}

	for (const line of lines) {
		const m = /^#\s*class\s*:?\s*(\d+)\s*$/i.exec(line.trim());
		if (m) {
			flush();
			cur = m[1];
			continue;
		}
		if (cur === null) {
			if (line.trim())
				skipped.push(line.trim());
			continue;
		}
		buf.push(line);
	}
	flush();
	return { dumps, order, skipped };
}

/* Order inside a column: walk from each bridge outwards, so a GEM port lands
 * near the mapper that names it and most connectors run level. */
function orderColumns(g) {
	const cols = TOPO_COLUMNS.map(() => []);
	const placed = new Set();
	const put = (k) => {
		if (placed.has(k))
			return;
		const n = g.nodes.get(k);
		if (!n)
			return;
		placed.add(k);
		cols[n.col].push(n);
	};
	const inbound = (k) => g.edges.filter((e) => e.to === k).map((e) => e.from);
	const outbound = (k) => g.edges.filter((e) => e.from === k).map((e) => e.to);
	const left = (k) => {
		for (const f of inbound(k)) {
			put(f);
			left(f);
		}
	};

	const sorted = [ ...g.nodes.values() ].sort((a, b) =>
		(b.used - a.used) || a.cls.localeCompare(b.cls) || a.id - b.id);
	for (const br of sorted.filter((n) => n.cls === '45')) {
		put(br.key);
		for (const p of inbound(br.key)) {
			put(p);
			left(p);
		}
		for (const p of outbound(br.key)) {
			put(p);
			for (const u of outbound(p)) {
				put(u);
				for (const v of outbound(u))
					put(v);
			}
		}
	}
	for (const n of sorted) {
		put(n.key);
		left(n.key);
	}
	/* Spare T-CONTs (no Alloc-ID, nothing on them) fold into one line. */
	const spare = cols[0].filter((n) => n.spare && !n.used && !g.edges.some((e) => e.from === n.key));
	if (spare.length > 1)
		cols[0] = cols[0].filter((n) => !spare.includes(n)).concat([ { fold: spare.length } ]);
	return cols;
}

/* ---------- the Topology section ---------- */

const TOPO_CSS = [
	'.odi-topo-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 14px; }',
	'.odi-topo-bar .cbi-section-descr { margin: 0; max-width: 78ch; }',
	'.odi-topo-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }',
	'.odi-topo-stamp { color: var(--text-color-low, #777); }',
	'.odi-topo-msg { margin: 8px 0; }',
	'.odi-topo-msg:empty { display: none; }',
	'.odi-topo-wrap { margin: 8px 0 10px; border: 1px solid var(--border-color-medium, rgba(0,0,0,0.15));',
	'	border-radius: 4px; overflow-x: auto; overflow-y: hidden; -webkit-overflow-scrolling: touch; }',
	'.odi-topo-graph { position: relative; }',
	'.odi-topo-grid { position: relative; display: grid; grid-template-columns: repeat(9, minmax(140px, 1fr));',
	'	gap: 0 26px; min-width: 1500px; padding: 10px; box-sizing: border-box; }',
	'.odi-topo-col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }',
	'.odi-topo-col h4 { margin: 0 0 2px; font-size: 13px; font-weight: 600; white-space: nowrap;',
	'	opacity: 0.7; }',
	'.odi-topo-box { display: flex; flex-direction: column; align-items: flex-start; gap: 1px;',
	'	width: 100%; box-sizing: border-box; margin: 0; padding: 6px 8px; text-align: left;',
	'	font: inherit; font-size: 13px; line-height: 1.3; cursor: pointer; color: inherit;',
	'	background: var(--background-color-high, #fff); border: 1px solid var(--border-color-medium, rgba(0,0,0,0.2));',
	'	border-left: 4px solid #1e88e5; border-radius: 3px; }',
	'.odi-topo-box.onu { border-left-color: #2e7d32; }',
	'.odi-topo-box.unused { border-style: dashed; border-left-width: 4px; opacity: 0.8; }',
	'.odi-topo-box.faded { opacity: 0.3; }',
	'.odi-topo-box[aria-pressed="true"] { outline: 2px solid #1e88e5; outline-offset: 1px; }',
	'.odi-topo-box.odi-topo-spare { cursor: default; font-size: 12.5px; opacity: 0.75; border-style: dashed; }',
	'.odi-topo-title { font-weight: 600; font-size: 14px; }',
	'.odi-topo-line { font-size: 12.5px; opacity: 0.85; }',
	'.odi-topo-flag { opacity: 0.6; font-style: italic; }',
	'.odi-topo-lines { position: absolute; left: 0; top: 0; pointer-events: none; overflow: visible; }',
	'.odi-topo-edge { fill: none; stroke: #1e88e5; stroke-width: 1.5; }',
	'.odi-topo-edge.unused { stroke: #9e9e9e; stroke-dasharray: 4 4; }',
	'.odi-topo-edge.faded { stroke: #ccc; stroke-dasharray: none; }',
	'.odi-topo-facts:empty { display: none; }',
	'.odi-topo-note { margin: 4px 0; font-size: 13px; }',
	'.odi-topo-note.bad { color: #b00020; }',
	'.odi-topo-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px;',
	'	margin-top: 6px; font-size: 13px; }',
	'.odi-topo-legend-item { display: inline-flex; align-items: center; gap: 6px; }',
	'.odi-topo-key { display: inline-block; width: 14px; height: 10px; background: #fff;',
	'	border: 1px solid rgba(0,0,0,0.3); border-left: 4px solid #1e88e5; border-radius: 2px; }',
	'.odi-topo-key.onu { border-left-color: #2e7d32; }',
	'.odi-topo-key.unused { border-style: dashed; border-left-width: 4px; }',
	'.odi-topo-key.edge { height: 0; border: 0; border-top: 2px solid #1e88e5; border-radius: 0;',
	'	background: none; }'
].join('\n');

let TOPO_ACTIVE = null;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
	window.addEventListener('resize', function() {
		if (TOPO_ACTIVE && TOPO_ACTIVE.draw)
			TOPO_ACTIVE.draw();
	});

function fetchTopology() {
	return fs.exec('/usr/sbin/odi-status', [ 'topology' ]).then(function(res) {
		if (res.code !== 0) {
			const why = (res.stderr || res.stdout || '').trim() || String(res.code);
			return {
				error: (/usage/i.test(why)
					? _('This image\'s odi-status has no topology command: ')
					: _('odi-status topology failed: ')) + why
			};
		}

		let data;

		try {
			data = JSON.parse(res.stdout || '{}');
		}
		catch (e) {
			return { error: _('odi-status topology returned invalid JSON: ') + e.message };
		}

		if (!data || !Array.isArray(data.lines))
			return { error: _('odi-status topology returned no "lines" array.') };
		if (!data.lines.length)
			return { error: _('odi-status topology returned an empty lines array.') };

		return { lines: data.lines.map(String) };
	}).catch(function(err) {
		return { error: _('odi-status is not available (is odi-tools installed?): ') + ((err && err.message) || err) };
	});
}

function topologySection() {
	const msg = E('div', { 'class': 'odi-topo-msg' });
	const host = E('div', { 'class': 'odi-topo-graph' });
	const wrap = E('div', { 'class': 'odi-topo-wrap' }, host);
	const facts = E('div', { 'class': 'odi-topo-facts' });
	const stamp = E('small', { 'class': 'odi-topo-stamp' });
	const button = E('button', { 'type': 'button', 'class': 'cbi-button cbi-button-action' }, _('Read again'));
	let graph = null;
	let run = 0;

	function note(text, kind) {
		return E('p', { 'class': 'odi-topo-note' + (kind ? ' ' + kind : '') }, text);
	}

	function paint() {
		const on = host.dataset.sel || null;
		const keep = on && graph ? pathOf(on, graph.edges) : null;

		Array.prototype.forEach.call(host.querySelectorAll('.odi-topo-box'), function(b) {
			const hit = keep && keep.has(b.dataset.key);
			b.classList.toggle('faded', !!keep && !hit);
			b.setAttribute('aria-pressed', on === b.dataset.key ? 'true' : 'false');
		});
		Array.prototype.forEach.call(host.querySelectorAll('.odi-topo-edge'), function(p) {
			p.classList.toggle('faded', !!keep && !(keep.has(p.dataset.from) && keep.has(p.dataset.to)));
		});
	}

	function box(n) {
		const b = E('button', {
			'type': 'button',
			'class': 'odi-topo-box' + (n.onu ? ' onu' : ' olt') + (n.used ? '' : ' unused'),
			'data-key': n.key,
			'aria-pressed': 'false'
		});

		b.appendChild(E('span', { 'class': 'odi-topo-title' }, n.title));
		n.lines.forEach(function(line) {
			b.appendChild(E('span', { 'class': 'odi-topo-line' }, line));
		});

		/* What the ONU made for itself sits unbridged on many lines; only a
		 * T-CONT says something by being unused. */
		if (!n.used && n.cls === '262')
			b.appendChild(E('span', { 'class': 'odi-topo-line odi-topo-flag' }, _('no GEM port in use')));
		else if (!n.used && !n.onu)
			b.appendChild(E('span', { 'class': 'odi-topo-line odi-topo-flag' }, _('stored, not in a path')));

		b.addEventListener('click', function() {
			host.dataset.sel = host.dataset.sel === n.key ? '' : n.key;
			paint();
		});
		return b;
	}

	/* One SVG over the columns: a curve from the right edge of one box to the
	 * left edge of the next, recomputed whenever the layout moves. The boxes
	 * stand on their own without it; each says what it points at. */
	function draw() {
		const svg = host.querySelector('svg.odi-topo-lines');
		if (!svg || !graph || typeof host.getBoundingClientRect !== 'function')
			return;

		const base = host.getBoundingClientRect();
		/* A detached or hidden panel has no layout: every box measures 0x0. */
		if (!base.width && !base.height)
			return;

		const at = new Map();
		Array.prototype.forEach.call(host.querySelectorAll('.odi-topo-box'), function(b) {
			if (b.dataset.key)
				at.set(b.dataset.key, b.getBoundingClientRect());
		});

		svg.setAttribute('width', String(host.scrollWidth));
		svg.setAttribute('height', String(host.scrollHeight));
		while (svg.firstChild)
			svg.removeChild(svg.firstChild);

		graph.edges.forEach(function(e) {
			const a = at.get(e.from);
			const b = at.get(e.to);
			if (!a || !b)
				return;

			const x1 = a.right - base.left + host.scrollLeft;
			const y1 = a.top + a.height / 2 - base.top + host.scrollTop;
			const x2 = b.left - base.left + host.scrollLeft;
			const y2 = b.top + b.height / 2 - base.top + host.scrollTop;
			const mid = (x1 + x2) / 2;
			const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			const from = graph.nodes.get(e.from);
			const to = graph.nodes.get(e.to);
			const used = from && to && from.used && to.used;

			p.setAttribute('d', 'M' + x1 + ',' + y1 + ' C' + mid + ',' + y1 + ' '
				+ mid + ',' + y2 + ' ' + x2 + ',' + y2);
			p.setAttribute('class', 'odi-topo-edge' + (used ? '' : ' unused'));
			p.setAttribute('data-from', e.from);
			p.setAttribute('data-to', e.to);
			svg.appendChild(p);
		});

		if (host.dataset.sel)
			paint();
	}

	function renderGraph(g) {
		const grid = E('div', { 'class': 'odi-topo-grid' });
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'odi-topo-lines');
		svg.setAttribute('aria-hidden', 'true');

		const cols = orderColumns(g);
		TOPO_COLUMNS.forEach(function(name, i) {
			const col = E('div', { 'class': 'odi-topo-col' });
			col.appendChild(E('h4', {}, name));
			cols[i].forEach(function(n) {
				if (n.fold) {
					col.appendChild(E('div', { 'class': 'odi-topo-box odi-topo-spare' },
						_('%d T-CONTs without an Alloc-ID').format(n.fold)));
				}
				else {
					col.appendChild(box(n));
				}
			});
			grid.appendChild(col);
		});

		dom.content(host, [ svg, grid ]);
	}

	function read() {
		const my = ++run;
		TOPO_ACTIVE = null;
		button.disabled = true;
		host.dataset.sel = '';
		dom.content(host, []);
		dom.content(facts, []);
		wrap.style.display = 'none';
		stamp.textContent = '';
		dom.content(msg, E('em', { 'class': 'spinning' },
			_('Reading %d MIB tables…').format(TOPO_CLASSES.length)));

		fetchTopology().then(function(res) {
			if (my !== run)
				return;

			button.disabled = false;

			if (res.error) {
				dom.content(msg, E('div', { 'class': 'alert-message warning' }, res.error));
				return;
			}

			const parsed = parseTopologyDumps(res.lines);
			const dumps = parsed.dumps;
			const failed = [];
			const partial = [];

			if (!parsed.order.length) {
				dom.content(msg, E('div', { 'class': 'alert-message warning' },
					_('odi-status topology returned no "# class N" markers; the tables cannot be told apart.')));
				return;
			}

			TOPO_CLASSES.forEach(function(cls) {
				const d = dumps[cls];

				if (!d) {
					failed.push('ME ' + cls);
					dumps[cls] = { instances: [] };
					return;
				}
				if (d.instances.some(function(inst) { return inst.truncated; })
					|| (d.rows != null && d.rows > d.instances.length))
					partial.push('ME ' + cls);
			});

			/* The ONU always creates the T-CONTs, so none means the read
			 * came back incomplete, not that the line has no T-CONT. */
			if (!failed.length && dumps['262'] && !dumps['262'].instances.length)
				failed.push('ME 262');

			graph = buildGraph(dumps);
			dom.content(msg, []);

			if (!graph.nodes.size) {
				dom.content(msg, E('div', { 'class': 'alert-message warning' },
					failed.length
						? _('The MIB could not be read (%s).').format(failed.join(', '))
						: _('The MIB holds nothing to draw: the OLT has not provisioned this ONU yet.')));
				return;
			}

			wrap.style.display = '';
			renderGraph(graph);
			TOPO_ACTIVE = { host: host, graph: graph, draw: draw };
			/* The view is not in the document until render() has returned, so
			 * measure on the next turn rather than against a detached tree. */
			setTimeout(draw, 0);
			stamp.textContent = _('Read at %s').format(new Date().toLocaleTimeString());

			if (failed.length)
				facts.appendChild(note(_('Not read: %s. Boxes from those tables are missing, so a path may look broken when it is not.').format(failed.join(', ')), 'bad'));
			if (partial.length)
				facts.appendChild(note(_('Read only in part, the dump was longer than the daemon will hold: %s. Entities past the cut are missing.').format(partial.join(', ')), 'bad'));

			graph.dangling.forEach(function(d) {
				const from = graph.nodes.get(d.from);
				facts.appendChild(note((from ? from.title : d.from) + ': its ' + d.what
					+ ' names ' + d.target + ', which does not exist.', 'bad'));
			});
			graph.notes.forEach(function(text) {
				facts.appendChild(note(text));
			});

			const extra = parsed.order.filter(function(cls) { return TOPO_CLASSES.indexOf(cls) < 0; });
			if (extra.length)
				facts.appendChild(note(_('MIB classes not drawn: %s').format(extra.join(', '))));
			if (parsed.skipped.length)
				facts.appendChild(note(_('Output before the first class marker: %s').format(parsed.skipped.join(' '))));
		}).catch(function(err) {
			if (my !== run)
				return;
			TOPO_ACTIVE = null;
			button.disabled = false;
			wrap.style.display = 'none';
			dom.content(host, []);
			dom.content(msg, E('div', { 'class': 'alert-message warning' },
				_('Could not draw the topology: ') + ((err && err.message) || err)));
		});
	}

	button.addEventListener('click', read);
	setTimeout(read, 0);

	const legend = E('div', { 'class': 'odi-topo-legend' }, [
		E('strong', {}, _('Legend')),
		E('span', { 'class': 'odi-topo-legend-item' }, [
			E('span', { 'class': 'odi-topo-key olt' }), _('created by the OLT')
		]),
		E('span', { 'class': 'odi-topo-legend-item' }, [
			E('span', { 'class': 'odi-topo-key onu' }), _('created by the ONU')
		]),
		E('span', { 'class': 'odi-topo-legend-item' }, [
			E('span', { 'class': 'odi-topo-key unused' }), _('stored, not on a path')
		]),
		E('span', { 'class': 'odi-topo-legend-item' }, [
			E('span', { 'class': 'odi-topo-key edge' }), _('connector: a pointer attribute (dashed: outside a used path)')
		])
	]);

	const body = E('div', { 'class': 'odi-topo' }, [
		E('div', { 'class': 'odi-topo-bar' }, [
			E('p', { 'class': 'cbi-section-descr' },
				_('The path the OLT provisioned, one box per managed entity. Read when this page opens and on Read again, never on the %d-second poll.').format(POLL_INTERVAL)),
			E('div', { 'class': 'odi-topo-actions' }, [ button, stamp ])
		]),
		msg,
		wrap,
		facts,
		legend
	]);

	return E('div', { 'class': 'cbi-section odi-topo-section' }, [
		E('h3', {}, _('Topology')),
		E('style', { 'type': 'text/css' }, TOPO_CSS),
		body
	]);
}

/* Returns the polled content in parts: the cable card sits between top and
 * cards, the topology card between cards and details. */
function topCards(m) {
	return [ bridgeCard(m), trafficFlowCard(m), trafficCard(m), stickCard(m), linkCard(m) ];
}

function renderBody(result) {
	const top = [];
	const nodes = [];
	const details = [];
	let current = null;

	if (result.error)
		top.push(E('div', { 'class': 'alert-message warning' }, result.error));

	try {
		const d = result.data || {};
		const m = model(d);

		current = m;
		recordTraffic(result.error ? null : m);

		topCards(m).forEach(function(n) { top.push(n); });
		nodes.push(E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:1em' }, [
			powerCard('rx', m.rx),
			powerCard('tx', m.tx)
		]));
		nodes.push(E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:1em' }, [
			registrationCard(m),
			transceiverCard(m)
		]));
		details.push(E('h3', {}, _('Details')));
		detailSections(d).forEach(function(n) { details.push(n); });
	}
	catch (e) {
		nodes.push(E('div', { 'class': 'alert-message warning' }, _('Status page could not render: ') + (e.message || e)));
	}

	return { top: top, cards: nodes, details: details, model: current };
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return fetchStatus();
	},

	render: function(initial) {
		const first = renderBody(initial || { error: _('No status yet') });
		const top = E('div', {}, first.top);
		const cards = E('div', {}, first.cards);
		const details = E('div', {}, first.details);
		const stamp = E('small', {}, _('Last update: %s').format(new Date().toLocaleTimeString()));

		let latest = first.model;
		const cable = cableSection(function() {
			if (latest)
				dom.content(top, topCards(latest));
		});
		cable.update(latest);

		poll.add(function() {
			return fetchStatus().then(function(result) {
				const next = renderBody(result);

				latest = next.model;
				dom.content(top, next.top);
				cable.update(latest);
				dom.content(cards, next.cards);
				dom.content(details, next.details);
				dom.content(stamp, _('Last update: %s').format(new Date().toLocaleTimeString()));
			});
		}, POLL_INTERVAL);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('XPON')),
			E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'cbi-section-descr' },
					_('Live state from odi-status, refreshed every %d seconds; the topology is read only when this page opens or Read again is pressed. Read-only.').format(POLL_INTERVAL)),
				stamp
			]),
			top,
			cable.node,
			cards,
			topologySection(),
			details
		]);
	}
});
