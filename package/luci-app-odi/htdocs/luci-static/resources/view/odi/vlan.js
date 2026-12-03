'use strict';
'require view';
'require fs';
'require poll';
'require dom';

/*
 * XPON VLAN page: read-only view of how the stick handles the ISP service
 * VLAN. The service VLAN is switched by the XPON hardware between the host
 * port and the PON; it is intentionally not a Linux VLAN interface, so it
 * never appears under Network -> Interfaces and no br0.100 exists.
 *
 * Sources:
 *   /usr/sbin/odi-settings get    - VLAN_CFG_TYPE, VLAN_MANU_MODE,
 *                                   VLAN_MANU_TAG_VID/PRI, VLAN_EAPOL_UNTAGGED
 *   /usr/sbin/odi-status summary  - vlan handling text, OLT services text,
 *                                   provision counts and provision_text
 *
 * Read-only: no writes, no service reloads. Missing fields render "-".
 */

const POLL_INTERVAL = 10;

const PRE_STYLE = 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0';

const SERVICE_COLUMNS = [
	{ label: 'SERVID', keys: [ 'servid', 'serv_id', 'service_id' ] },
	{ label: 'DIRECTION', keys: [ 'direction', 'dir' ] },
	{ label: 'USFID', keys: [ 'usfid', 'unfid' ] },
	{ label: 'DSFID', keys: [ 'dsfid' ] },
	{ label: 'UNIMASK', keys: [ 'unimask' ] },
	{ label: 'OUT TAG VID', keys: [ 'out_tag_vid', 'out_vid' ] },
	{ label: 'OUT TAG PRI', keys: [ 'out_tag_pri', 'out_pri' ] }
];

const PROVISION_LABELS = {
	rows: _('Managed entity rows'),
	tconts: _('T-CONTs'),
	gem_ports: _('GEM ports'),
	vlans: _('VLANs'),
	traffic_descriptors: _('Traffic descriptors'),
	services: _('Services'),
	mib_data_sync: _('MIB data sync')
};

function fmt(v) {
	if (v === null || v === undefined || v === '')
		return '-';

	if (typeof v === 'object')
		return JSON.stringify(v);

	return String(v);
}

function preBlock(text) {
	return E('pre', { 'style': PRE_STYLE }, text);
}

function section(title, body) {
	return E('div', { 'class': 'cbi-section' }, [
		E('h3', {}, title),
		body
	]);
}

function kvTable(rows) {
	return E('table', { 'class': 'table' }, rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, [
			E('th', { 'class': 'th' }, r[0]),
			E('td', { 'class': 'td left' }, fmt(r[1]))
		]);
	}));
}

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

function lines(text) {
	if (typeof text !== 'string')
		return [];

	return text.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
}

function parsePairs(line) {
	const out = {};
	const re = /([A-Za-z0-9_.\-]+)=([^\s,;]+)/g;
	let m;

	while ((m = re.exec(line)) !== null)
		out[m[1].toLowerCase()] = m[2].replace(/[)\]]+$/, '');

	return out;
}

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

function tagMode(v) {
	if (v.VLAN_MANU_MODE === '0')
		return _('Router tags (transparent)');

	if (v.VLAN_MANU_MODE === '1')
		return v.VLAN_MANU_TAG_VID
			? _('Stick tags (VLAN %s)').format(v.VLAN_MANU_TAG_VID)
			: _('Stick tags');

	return '-';
}

function cfgMode(v) {
	if (v.VLAN_CFG_TYPE === '1')
		return _('Manual');

	if (v.VLAN_CFG_TYPE === '0')
		return _('OLT provisioned');

	return '-';
}

function eapolMode(v) {
	if (v.VLAN_EAPOL_UNTAGGED === '1')
		return _('Yes');

	if (v.VLAN_EAPOL_UNTAGGED === '0')
		return _('No');

	return '-';
}

function modeHelp(v) {
	if (v.VLAN_MANU_MODE === '0')
		return _('The stick adds and removes no tag; the router (or another device) must put the service VLAN on the frames.');

	if (v.VLAN_MANU_MODE === '1')
		return _('The stick adds the service tag to untagged host traffic on the way to the PON; the router sends untagged frames.');

	return _('The tagging mode is not reported by the backend.');
}

function fetchSettings() {
	return fs.exec('/usr/sbin/odi-settings', [ 'get' ]).then(function(res) {
		try {
			return JSON.parse(res.stdout || '{}');
		}
		catch (e) {
			return {};
		}
	}).catch(function() {
		return {};
	});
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

function fetchL2() {
	return fs.exec('/usr/sbin/odi-status', [ 'l2' ]).then(function(res) {
		if (res.code !== 0)
			return { error: _('odi-status l2 failed: ') + ((res.stderr || res.stdout || '').trim() || res.code) };

		try {
			return JSON.parse(res.stdout || '{}');
		}
		catch (e) {
			return { error: _('odi-status l2 returned invalid JSON: ') + e.message };
		}
	}).catch(function(err) {
		return { error: _('The switch L2 table is not available: ') + ((err && err.message) || err) };
	});
}

function num(v) {
	const n = Number(v);
	return isFinite(n) ? n : null;
}

function fmtRate(bps) {
	if (bps === null || bps === undefined)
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
	if (n === null || n === undefined)
		return '-';

	if (n >= 1073741824)
		return (n / 1073741824).toFixed(2) + ' GiB';

	if (n >= 1048576)
		return (n / 1048576).toFixed(1) + ' MiB';

	if (n >= 1024)
		return (n / 1024).toFixed(1) + ' KiB';

	return n + ' B';
}

function portName(p) {
	if (p === 0)
		return _('Host (SFP)');

	if (p === 2)
		return _('Operator (fibre)');

	if (p === 3)
		return _('Stick (CPU)');

	return p === null ? '-' : _('Port %s').format(p);
}

/* Bridge-mode summary: the service VLAN is switched inside the XPON, never
 * turned into a Linux VLAN interface. */
function bridgeCard(v, d) {
	const tsvc = (d.traffic && Array.isArray(d.traffic.services)) ? d.traffic.services : [];
	const vlans = [];

	tsvc.forEach(function(s) {
		if (s.vlan !== null && vlans.indexOf(s.vlan) < 0)
			vlans.push(s.vlan);
	});

	return section(_('Bridge mode'), E('div', {}, [
		kvTable([
			[ _('Mode'), _('Layer 2 bridge (no NAT, no routing)') ],
			[ _('Service VLANs'), vlans.length ? vlans.map(function(x) { return 'VLAN ' + x; }).join(', ') : '-' ],
			[ _('Host tagging'), tagMode(v) ],
			[ _('Management'), _('Untagged on eth0.2 / br0') ],
			[ _('br0.100'), _('Not created') ]
		]),
		E('p', { 'class': 'cbi-section-descr' },
			_('The host router tags the service VLANs; the RTL9602C switch forwards them to the PON. The CPU sees only management and OMCI. No service VLAN becomes a Linux interface.'))
	]));
}

function vlanCard(v, d, svc) {
	const rows = [];
	const traffic = d.traffic || {};
	const tsvc = Array.isArray(traffic.services) ? traffic.services : [];
	const flows = Array.isArray(traffic.flows) ? traffic.flows : [];

	function flowNow(gem) {
		if (gem === null || gem === undefined)
			return '-';

		const f = flows.filter(function(x) { return x.gem === gem; });

		if (!f.length)
			return '-';

		return f.map(function(x) {
			return (x.dir === 'us' ? '↑ ' : '↓ ') + fmtRate(x.bps);
		}).join(' · ');
	}

	rows.push({
		vlan: '-',
		what: _('Management'),
		host: _('Untagged (eth0.2)'),
		stick: _('Ends here (br0)'),
		fibre: '-',
		now: '-'
	});

	tsvc.forEach(function(s) {
		const gems = [];

		if (s.us_gem !== null && gems.indexOf(s.us_gem) < 0)
			gems.push(s.us_gem);

		if (s.ds_gem !== null && gems.indexOf(s.ds_gem) < 0)
			gems.push(s.ds_gem);

		const tagged = v.VLAN_MANU_MODE === '1' && String(v.VLAN_MANU_TAG_VID) === String(s.vlan);

		rows.push({
			vlan: s.vlan,
			what: _('OLT service'),
			host: tagged ? _('Tagged, or stick-tagged') : _('Tagged'),
			stick: tagged ? _('Adds VLAN %s to untagged frames').format(s.vlan) : _('Passes through'),
			fibre: gems.length ? gems.map(function(g) { return 'GEM ' + g; }).join(', ') : '-',
			now: flowNow(s.ds_gem)
		});
	});

	if (flows.some(function(f) { return f.gem === 2046; })) {
		rows.push({
			vlan: '-',
			what: _('OLT multicast'),
			host: '-',
			stick: _('Passes through'),
			fibre: 'GEM 2046',
			now: flowNow(2046)
		});
	}

	/* Fallback for a backend without the traffic member: show the service
	 * rows the page already knows how to parse. */
	if (!tsvc.length && svc.rows.length) {
		svc.rows.forEach(function(r) {
			const vid = r['OUT TAG VID'] && r['OUT TAG VID'] !== '-' ? r['OUT TAG VID'] : '-';

			rows.push({
				vlan: vid,
				what: _('OLT service'),
				host: vid === '-' ? '-' : _('Tagged'),
				stick: _('Passes through'),
				fibre: '-',
				now: '-'
			});
		});
	}

	const head = [ _('VLAN'), _('What for'), _('Host SFP port'), _('Stick'), _('Operator fibre'), _('Now') ];
	const body = rows.map(function(r) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left' }, fmt(r.vlan)),
			E('td', { 'class': 'td left' }, r.what),
			E('td', { 'class': 'td left' }, r.host),
			E('td', { 'class': 'td left' }, r.stick),
			E('td', { 'class': 'td left' }, r.fibre),
			E('td', { 'class': 'td left' }, r.now)
		]);
	});

	return section(_('VLANs'), E('div', {}, [
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, head.map(function(h) { return E('th', { 'class': 'th' }, h); }))
		].concat(body)),
		E('p', { 'class': 'cbi-section-descr' },
			_('Management is untagged on the host side; the service VLANs stay tagged through the switch. Only the OLT sees the fibre side of each GEM.'))
	]));
}

function macCard(l2) {
	const rows = (l2 && Array.isArray(l2.rows)) ? l2.rows : [];

	if (!rows.length)
		return section(_('MAC table'), E('p', { 'class': 'cbi-section-descr' },
			(l2 && l2.error) ? l2.error : _('No L2 table rows reported.')));

	const head = [ _('MAC address'), _('Where'), _('VLAN'), _('Entry'), _('Index') ];
	const body = rows.map(function(r) {
		const vid = r.vid === 0 || r.vid === null ? _('untagged') : r.vid;
		const entry = [ r.state || '-', r.tag ].filter(function(x) { return x; }).join(' · ');

		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'font-family:monospace' }, r.mac || '-'),
			E('td', { 'class': 'td left' }, portName(r.port)),
			E('td', { 'class': 'td left' }, vid),
			E('td', { 'class': 'td left' }, entry || '-'),
			E('td', { 'class': 'td left', 'style': 'font-family:monospace' }, r.index || '-')
		]);
	});

	return section(_('MAC table'), E('div', {}, [
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, head.map(function(h) { return E('th', { 'class': 'th' }, h); }))
		].concat(body)),
		E('p', { 'class': 'cbi-section-descr' },
			_('%s rows. The switch learns service MACs in hardware; VLAN 0 is untagged management traffic. Port 3 is the stick’s own CPU path.').format(rows.length))
	]));
}

function statsCard(d) {
	const t = d.traffic || {};
	const pon = t.pon || {};
	const uni = t.uni || {};
	const head = [ _('Port'), _('Received'), _('Sent'), _('In rate'), _('Out rate') ];
	const rows = [
		[ _('PON (fibre)'), fmtBytes(pon.in_octets), fmtBytes(pon.out_octets), fmtRate(pon.in_bps), fmtRate(pon.out_bps) ],
		[ _('Host (SFP)'), fmtBytes(uni.in_octets), fmtBytes(uni.out_octets), fmtRate(uni.in_bps), fmtRate(uni.out_bps) ]
	];

	return section(_('Switch counters'), E('div', {}, [
		E('table', { 'class': 'table' }, [
			E('tr', { 'class': 'tr table-titles' }, head.map(function(h) { return E('th', { 'class': 'th' }, h); }))
		].concat(rows.map(function(r) {
			return E('tr', { 'class': 'tr' }, r.map(function(x) { return E('td', { 'class': 'td left' }, x); }));
		}))),
		E('p', { 'class': 'cbi-section-descr' },
			_('Hardware counters since boot, sampled over %s s. They include frames the CPU never handles; the service path is switched in hardware.').format(
				t.sample_s !== undefined ? t.sample_s : '-'))
	]));
}

function renderBody(data) {
	const v = data.settings || {};
	const st = data.status || {};
	const d = st.data || {};
	const l2 = data.l2 || {};
	const prov = parseProvision(d.provision_text);
	const svc = parseServices(d.services);
	const nodes = [];

	if (st.error)
		nodes.push(E('div', { 'class': 'alert-message warning' }, st.error));

	if (!Object.keys(v).length)
		nodes.push(E('div', { 'class': 'alert-message warning' },
			_('odi-settings did not return VLAN settings (is odi-config installed?).')));

	nodes.push(bridgeCard(v, d));
	nodes.push(vlanCard(v, d, svc));
	nodes.push(macCard(l2));
	nodes.push(statsCard(d));

	nodes.push(section(_('Tagging settings'), E('div', {}, [
		kvTable([
			[ _('VLAN tagging'), tagMode(v) ],
			[ _('VLAN configuration'), cfgMode(v) ],
			[ _('Service VLAN ID'), v.VLAN_MANU_TAG_VID ],
			[ _('Service VLAN priority'), v.VLAN_MANU_TAG_PRI ],
			[ _('EAPOL untagged'), eapolMode(v) ]
		]),
		E('p', { 'class': 'cbi-section-descr' }, modeHelp(v))
	])));

	nodes.push(section(_('Raw switch VLAN handling'), d.vlan
		? preBlock(String(d.vlan))
		: E('p', { 'class': 'cbi-section-descr' }, _('No VLAN handling text reported by odi-status.'))));

	nodes.push(section(_('OLT services'), E('div', {}, [
		tableOf(svc.rows, _('No service rows reported')),
		svc.raw.length ? E('h4', {}, _('Unparsed service lines')) : '',
		svc.raw.length ? preBlock(svc.raw.join('\n')) : ''
	])));

	nodes.push(section(_('OLT-provisioned VLANs and GEM ports'), E('div', {}, [
		E('h4', {}, _('VLANs')),
		tableOf(prov.vlan, _('No VLAN lines in provision output')),
		E('h4', {}, _('GEM ports')),
		tableOf(prov.gem, _('No GEM port lines in provision output')),
		prov.other.length ? E('h4', {}, _('Unparsed provision lines')) : '',
		prov.other.length ? preBlock(prov.other.join('\n')) : ''
	])));

	nodes.push(section(_('Provision summary'), kvTable(
		Object.keys(PROVISION_LABELS).map(function(k) {
			const value = (d.provision && d.provision[k] !== undefined)
				? d.provision[k]
				: null;

			return [ PROVISION_LABELS[k], value ];
		})
	)));

	return nodes;
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return Promise.all([ fetchSettings(), fetchStatus(), fetchL2() ]);
	},

	render: function(initial) {
		const body = E('div', {});
		const stamp = E('small', {}, _('Last update: %s').format(new Date().toLocaleTimeString()));

		function refresh() {
			return Promise.all([ fetchSettings(), fetchStatus(), fetchL2() ]).then(function(res) {
				dom.content(body, renderBody({ settings: res[0], status: res[1], l2: res[2] }));
				dom.content(stamp, _('Last update: %s').format(new Date().toLocaleTimeString()));
			});
		}

		dom.content(body, renderBody({ settings: initial[0], status: initial[1], l2: initial[2] }));

		poll.add(refresh, POLL_INTERVAL);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('XPON VLAN')),
			E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'cbi-section-descr' },
					_('Read-only view of the ISP service VLAN as handled by the XPON switch. ' +
					  'Refreshed every %d seconds; no settings are written here.').format(POLL_INTERVAL)),
				E('div', { 'class': 'alert-message warning' },
					_('This is a hardware-switched VLAN, not a Linux VLAN device. ' +
					  'No br0.100 is created; the management bridge stays untagged on eth0.2. ' +
					  'Edit the tagging mode and VID in Network \u2192 XPON / OMCI \u2192 VLAN.')),
				E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:.5em; align-items:center' }, [
					E('a', {
						'class': 'cbi-button cbi-button-action',
						'href': L.url('admin/network/odi')
					}, _('Configure XPON VLANs')),
					E('button', {
						'class': 'cbi-button cbi-button-action',
						'click': function(ev) {
							ev.preventDefault();
							refresh();
						}
					}, _('Refresh')),
					stamp
				])
			]),
			body
		]);
	}
});
