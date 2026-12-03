'use strict';
'require view';
'require fs';
'require poll';
'require dom';

/*
 * XPON Channels: the OLT-provisioned services and GEM ports, grouped by
 * T-CONT, with live per-GEM rates. Read-only.
 *
 * Data comes from `/usr/sbin/odi-channels`, which prints one JSON object:
 * summary, tconts[] (each with gems[]), services[], raw{} and errors[].
 * A value the stick did not report is null and is drawn as a dash.
 */

const POLL_INTERVAL = 10;
const RAW_SOURCES = [
	[ 'provision', 'omcli provision' ],
	[ 'conn', 'omcli conn' ],
	[ 'services', 'omcli services' ],
	[ 'qmap', 'omcli dump qmap' ],
	[ 'ponq', '/proc/odi_gpon/ponq' ],
	[ 'flows', '/proc/odi_gpon/flows' ]
];

function readChannels() {
	return fs.exec('/usr/sbin/odi-channels', []).then(function(res) {
		if (res.code !== 0)
			return { error: _('odi-channels failed: ') + ((res.stderr || res.stdout || '').trim() || res.code) };

		try {
			return { data: JSON.parse(res.stdout) };
		}
		catch (e) {
			return { error: _('odi-channels returned invalid JSON: ') + e.message };
		}
	}).catch(function(err) {
		return { error: _('odi-channels is not available: ') + ((err && err.message) || err) };
	});
}

function has(v) {
	return v !== null && v !== undefined && v !== '';
}

function fmt(v) {
	return has(v) ? String(v) : '-';
}

function list(a) {
	return (Array.isArray(a) && a.length) ? a.join(', ') : '-';
}

function fmtRate(bps) {
	if (!has(bps))
		return '-';

	if (bps >= 1e9)
		return (bps / 1e9).toFixed(2) + ' Gbit/s';

	if (bps >= 1e6)
		return (bps / 1e6).toFixed(2) + ' Mbit/s';

	if (bps >= 1e3)
		return (bps / 1e3).toFixed(1) + ' kbit/s';

	return Math.round(bps) + ' bit/s';
}

function fmtBytes(n) {
	if (!has(n))
		return '-';

	if (n >= 1073741824)
		return (n / 1073741824).toFixed(2) + ' GiB';

	if (n >= 1048576)
		return (n / 1048576).toFixed(1) + ' MiB';

	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' KiB';

	return n + ' B';
}

function directionName(d) {
	if (d === 'upstream')
		return _('Upstream');

	if (d === 'downstream')
		return _('Downstream');

	if (d === 'bidirectional')
		return _('Both');

	return '-';
}

function stateName(s) {
	return has(s) ? s : _('no service');
}

function rates(o) {
	return E('div', { 'style': 'white-space:nowrap' }, [
		E('div', {}, '↓ ' + fmtRate(o.ds_bps)),
		E('div', {}, '↑ ' + fmtRate(o.us_bps))
	]);
}

function counters(o) {
	function line(arrow, frames, bytes) {
		return E('div', {}, arrow + ' ' + (has(frames)
			? _('%s frames, %s').format(frames, fmtBytes(bytes))
			: '-'));
	}

	return E('div', { 'style': 'white-space:nowrap' }, [
		line('↓', o.ds_frames, o.ds_bytes),
		line('↑', o.us_frames, o.us_bytes)
	]);
}

/* Scheduling of one T-CONT's queues, from the OMCI view and the hardware. */
function scheduling(t) {
	const omci = (t.omci_queues || []).map(function(q) {
		return _('OMCI queue %s: %s, priority/weight %s').format(
			fmt(q.qid), q.policy === 'SP' ? _('strict') : fmt(q.policy), fmt(q.priority_weight));
	});
	const hw = (t.queues || []).filter(function(q) {
		return has(q.wfq);
	}).map(function(q) {
		return _('hardware queue %s: %s, weight %s, CIR %s, PIR %s').format(
			q.queue, q.wfq ? 'WFQ' : _('strict'), fmt(q.weight), fmt(q.cir), fmt(q.pir));
	});

	return omci.concat(hw).join('; ');
}

function cell(content) {
	return E('td', { 'class': 'td left' }, content);
}

function groupRow(t) {
	const title = has(t.id)
		? _('T-CONT %s · Alloc-ID %s').format(t.id, fmt(t.alloc_id))
		: _('No T-CONT (downstream only)');
	const info = [];

	if (has(t.hw_tcont))
		info.push(_('hardware T-CONT %s').format(t.hw_tcont) + (t.enabled === false ? ' ' + _('(disabled)') : ''));

	info.push(_('VLAN %s').format(list(t.vlans)));
	info.push('↓ %s ↑ %s'.format(fmtRate(t.ds_bps), fmtRate(t.us_bps)));

	if (scheduling(t))
		info.push(scheduling(t));

	return E('tr', { 'class': 'tr cbi-rowstyle-2' }, [
		E('td', { 'class': 'td left', 'colspan': '9' }, [
			E('strong', {}, title),
			E('div', { 'class': 'cbi-section-descr', 'style': 'margin:0' }, info.join(' · '))
		])
	]);
}

function gemRow(t, g) {
	return E('tr', { 'class': 'tr' }, [
		cell(has(t.id) ? '%s / %s'.format(t.id, fmt(t.alloc_id)) : '-'),
		cell(fmt(g.gem)),
		cell(list(g.vlans)),
		cell(directionName(g.direction)),
		cell(fmt(g.queue)),
		cell(list(g.priorities)),
		cell(rates(g)),
		cell(counters(g)),
		cell(stateName(g.state) + ((g.services || []).length ? ' (#' + g.services.join(', #') + ')' : ''))
	]);
}

function summaryTable(d) {
	const s = d.summary || {};

	return E('table', { 'class': 'table' }, [
		[ _('Services'), s.services ],
		[ _('GEM ports'), s.gem_ports ],
		[ _('T-CONTs'), s.tconts ],
		[ _('MIB data sync'), s.mib_data_sync ],
		[ _('Rate sample'), has(d.sample_s) ? d.sample_s + ' s' : null ]
	].map(function(r) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'width': '33%' }, r[0]),
			cell(fmt(r[1]))
		]);
	}));
}

function channelTable(d) {
	const head = [ _('T-CONT / Alloc-ID'), _('GEM'), _('VLAN'), _('Direction'), _('Queue'),
		_('802.1p'), _('Live rate'), _('Since boot'), _('Service') ];
	const rows = [ E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
		return E('th', { 'class': 'th' }, h);
	})) ];

	(d.tconts || []).forEach(function(t) {
		rows.push(groupRow(t));

		(t.gems || []).forEach(function(g) {
			rows.push(gemRow(t, g));
		});

		if (!(t.gems || []).length)
			rows.push(E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'colspan': '9' }, _('No GEM port on this T-CONT.'))
			]));
	});

	if (rows.length === 1)
		return E('p', { 'class': 'cbi-section-descr' },
			_('The OLT has not provisioned any T-CONT or GEM port.'));

	return E('div', { 'style': 'overflow-x:auto' }, E('table', { 'class': 'table' }, rows));
}

function serviceTable(d) {
	const services = d.services || [];

	if (!services.length)
		return E('p', { 'class': 'cbi-section-descr' }, _('No services reported.'));

	const head = [ _('ID'), _('VLAN'), _('GEM up / down'), _('State'), _('Rule'), _('Tag actions (outer / inner)'),
		_('Queue'), _('802.1p') ];

	return E('div', { 'style': 'overflow-x:auto' }, E('table', { 'class': 'table' }, [
		E('tr', { 'class': 'tr table-titles' }, head.map(function(h) {
			return E('th', { 'class': 'th' }, h);
		}))
	].concat(services.map(function(s) {
		return E('tr', { 'class': 'tr' }, [
			fmt(s.id),
			fmt(s.vlan),
			'%s / %s'.format(fmt(s.us_gem), fmt(s.ds_gem)),
			stateName(s.state),
			_('%s, generation %s, UNI mask %s').format(fmt(s.kind), fmt(s.rule_gen), fmt(s.uni_mask)),
			'%s / %s'.format(fmt(s.outer_action), fmt(s.inner_action)),
			fmt(s.queue),
			fmt(s.priority)
		].map(cell));
	}))));
}

function renderBody(result) {
	if (result.error)
		return [ E('div', { 'class': 'alert-message warning' }, result.error) ];

	const d = result.data || {};
	const nodes = [];

	if ((d.errors || []).length)
		nodes.push(E('div', { 'class': 'alert-message warning' },
			_('Some sources could not be read: %s').format(d.errors.join(', '))));

	nodes.push(E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('Summary')), summaryTable(d) ]));
	nodes.push(E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, _('Channels by T-CONT')),
		channelTable(d),
		E('p', { 'class': 'cbi-section-descr' },
			_('Rates and totals count GEM payload bytes. A dash means the stick has no counter or value for that item; “no service” marks a GEM port that no service uses, such as multicast.'))
	]));
	nodes.push(E('div', { 'class': 'cbi-section' }, [ E('h3', {}, _('Services')), serviceTable(d) ]));

	return nodes;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return readChannels();
	},

	render: function(result) {
		const body = E('div', {});
		const blocks = {};

		/* The raw blocks are built once so that polling keeps them open. */
		const raw = E('details', { 'class': 'cbi-section' }, [
			E('summary', {}, _('Raw source output'))
		].concat(RAW_SOURCES.map(function(src) {
			blocks[src[0]] = E('pre', { 'style': 'overflow-x:auto' }, '-');

			return E('div', {}, [ E('h4', {}, src[1]), blocks[src[0]] ]);
		})));

		function update(res) {
			const lines = (res.data && res.data.raw) || {};

			dom.content(body, renderBody(res));

			RAW_SOURCES.forEach(function(src) {
				dom.content(blocks[src[0]], document.createTextNode((lines[src[0]] || []).join('\n') || '-'));
			});
		}

		update(result);

		poll.add(function() {
			return readChannels().then(update);
		}, POLL_INTERVAL);

		return E('div', {}, [
			E('h2', {}, _('XPON Channels')),
			E('div', { 'class': 'cbi-map-descr' },
				_('Services and GEM ports provisioned by the OLT, grouped by T-CONT. Read-only, refreshed every %d seconds.').format(POLL_INTERVAL)),
			body,
			raw
		]);
	}
});
