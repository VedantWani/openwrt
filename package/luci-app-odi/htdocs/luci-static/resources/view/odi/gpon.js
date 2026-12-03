'use strict';
'require view';
'require fs';
'require ui';

/*
 * XPON / OMCI page for the ODI DFP-34X-2C2.
 *
 * The backend is /usr/sbin/odi-settings, which reads/writes the odi-oss
 * config store (lastgood.xml / lastgood_hs.xml / odi.conf) through
 * /etc/scripts/flash and reloads omcid through /etc/scripts/apply.sh.
 * It deliberately does not use UCI: on this stick /etc/config is in the
 * read-only squashfs, and the persistent store is the jffs2 config
 * partition mounted at /var/config.
 *
 * Fields marked "gated" are OMCI identity overrides. They are only sent
 * while IDENTITY_FLAG exists; otherwise the inputs are locked and omitted
 * from the save request.
 *
 * Cost badges say what a change does to the running ONU:
 *   LIVE                - applied without restarting anything
 *   SERVICE RESTART     - a daemon is reloaded; management may stall briefly
 *   INTERRUPTS INTERNET - the PON/OMCI session re-establishes; internet drops
 *   REBOOT              - takes effect only after the ONU reboots
 *   STORED              - saved to odi.conf; no service in this port consumes it yet
 *   TRIAL               - stored now, applied on next boot with automatic fallback
 * A field's own cost overrides its section's. A section without a cost
 * shows the most severe cost of its fields.
 */

const IDENTITY_FLAG = '/var/config/omci-identity.on';

const COST_CLASS = {
	'LIVE': 'success',
	'SERVICE RESTART': 'notice',
	'TRIAL': 'notice',
	'INTERRUPTS INTERNET': 'warning',
	'STORED': 'warning',
	'REBOOT': 'danger'
};

const COST_RANK = {
	'LIVE': 0,
	'SERVICE RESTART': 1,
	'TRIAL': 2,
	'STORED': 2,
	'INTERRUPTS INTERNET': 3,
	'REBOOT': 4
};

const SECTIONS = [
	{
		title: _('Production'),
		cost: 'INTERRUPTS INTERNET',
		note: _('The ONU-G vendor ID is reported independently of the XPON serial prefix.'),
		fields: [
			{ key: 'ONU_VENDOR_ID', label: _('Product vendor'), gated: true,
			  help: _('Exactly 4 printable ASCII characters reported as ONU-G vendor ID; overrides the serial prefix. The current value is shown below; honored only while the identity override flag exists.') }
		]
	},
	{
		title: _('XPON identity'),
		cost: 'INTERRUPTS INTERNET',
		note: _('Changing the identity re-registers the ONU with the OLT and interrupts service for about ten seconds.'),
		fields: [
			{ key: 'GPON_SN', label: _('XPON serial'), help: _('The serial the OLT authenticates. Hex or ASCII, matching your ISP.') },
			{ key: 'GPON_PLOAM_PASSWD', label: _('PLOAM password'), type: 'password' },
			{ key: 'LOID', label: _('LOID'), help: _('LOID_OLD is written to the same value, so the current LOID is the one answered.') },
			{ key: 'LOID_PASSWD', label: _('LOID password'), type: 'password' },
			{ key: 'GPON_ONU_MODEL', label: _('ONU model') },
			{ key: 'ONU_HW_VERSION', label: _('Hardware version'), help: _('Odi-only key, read by omcid.') },
			{ key: 'OMCI_VENDOR_PRODUCT_CODE', label: _('OMCI vendor product code'), gated: true,
			  help: _('Override sent only while the identity override flag file exists.') },
			{ key: 'OMCI_SW_VER1', label: _('OMCI software version 1'), gated: true },
			{ key: 'OMCI_SW_VER2', label: _('OMCI software version 2'), gated: true },
			{ key: 'OMCC_VER', label: _('OMCC version'), gated: true }
		]
	},
	{
		title: _('MAC'),
		cost: 'REBOOT',
		note: _('The stored value is applied at boot to eth0, eth0.2 and br0.'),
		fields: [
			{ key: 'ELAN_MAC_ADDR', label: _('UNI MAC address'), help: _('12 hex digits, no separators; sets eth0, eth0.2 and br0 at boot. Colons, hyphens and dots are removed.') }
		]
	},
	{
		title: _('OMCI'),
		cost: 'INTERRUPTS INTERNET',
		fields: [
			{ key: 'OMCI_ACCEPT_REBOOT', label: _('OLT reboot request'), type: 'select',
			  options: [['0', _('Refuse')], ['1', _('Accept and reboot')], ['2', _('Acknowledge only')]], cost: 'LIVE' },
			{ key: 'OLT_SW_DOWNLOAD', label: _('OLT software download'), type: 'select',
			  options: [['accept', _('Accept and discard')], ['reject', _('Reject')]], cost: 'LIVE' },
			{ key: 'OMCI_UNKNOWN_ME_OK', label: _('Allow unknown managed entities'), type: 'flag' },
			{ key: 'OMCI_FIXED_ME', label: _('Fixed managed entities'), help: _('Space-separated class IDs, as in odi-oss docs/SETTINGS.md.') },
			{ key: 'OMCI_PRIVATE_ME', label: _('Private managed entities') },
			{ key: 'OMCI_VEIP', label: _('VEIP enabled'), type: 'flag' },
			{ key: 'OMCI_VEIP_SLOT_ID', label: _('VEIP slot ID') },
			{ key: 'OMCI_POTS_PORTS', label: _('VoIP POTS ports') },
			{ key: 'OMCI_POTS_SLOT_ID', label: _('VoIP POTS slot ID') },
			{ key: 'OMCI_UNI_LOCK', label: _('Honour OLT UNI lock'), type: 'flag', cost: 'LIVE',
			  help: _('Warning: on this SFP the UNI is the host port; a lock cuts the web UI and SSH too.') }
		]
	},
	{
		title: _('VLAN'),
		cost: 'LIVE',
		fields: [
			{ key: 'VLAN_CFG_TYPE', label: _('VLAN configuration'), type: 'select',
			  options: [['0', _('OLT provisioned')], ['1', _('Manual')]] },
			{ key: 'VLAN_MANU_MODE', label: _('Manual tag mode'), type: 'select',
			  options: [['0', _('Router tags (transparent)')], ['1', _('Stick tags')]] },
			{ key: 'VLAN_MANU_TAG_VID', label: _('Service VLAN ID') },
			{ key: 'VLAN_MANU_TAG_PRI', label: _('Service VLAN priority') },
			{ key: 'VLAN_EAPOL_UNTAGGED', label: _('Keep EAPOL untagged'), type: 'flag' }
		]
	},
	{
		title: _('Host port'),
		cost: 'TRIAL',
		note: _('Host port changes are trials: they are stored now and applied on the next boot, with automatic fallback.'),
		fields: [
			{ key: 'HOST_SERDES', label: _('SerDes mode'), type: 'select',
			  options: [['', _('Default (Fiber 1G)')], ['fiber1g', _('Fiber 1G (1000BASE-X)')], ['2500basex', _('2500BASE-X')], ['hisgmii', _('HiSGMII')]] },
			{ key: 'HOST_AUTONEG', label: _('Auto-negotiation'), type: 'select',
			  options: [['', _('Default (on)')], ['on', _('On')], ['off', _('Off (forced 1G)')]] }
		]
	},
	{
		title: _('Services'),
		cost: 'STORED',
		note: _('STORED options are written to odi.conf for compatibility with the odi-oss services, ' +
		        'which this port does not run yet. OMCI and laser options use the badge shown on the option.'),
		fields: [
			{ key: 'SYSLOG_SERVER', label: _('Syslog server') },
			{ key: 'NTP_SERVER', label: _('NTP server') },
			{ key: 'IGMP_SNOOPING', label: _('IGMP snooping'), type: 'flag' },
			{ key: 'IGMP_PON_DROP', label: _('Drop IGMP from PON'), type: 'flag' },
			{ key: 'MLD_SNOOPING', label: _('MLD snooping'), type: 'flag' },
			{ key: 'SFP_HOST_DDM', label: _('Host digital diagnostics (DDM)'), type: 'flag' },
			{ key: 'GPON_DYING_GASP', label: _('Dying gasp'), type: 'flag' },
			{ key: 'GPON_KEEP_DISABLE', label: _('Keep GPON disabled'), type: 'flag' },
			{ key: 'OMCI_GEM_US_RATE', label: _('GEM upstream rate'), type: 'select',
			  options: [['', _('Default')], ['0', _('Off (unlimited)')], ['1', _('Apply OLT rate')]], cost: 'REBOOT' },
			{ key: 'OMCI_TCONT_ALLOC_UNSET', label: _('T-CONT alloc unset'), type: 'select',
			  options: [['', _('Default (PLOAM Alloc-ID)')], ['ploam', _('Report PLOAM Alloc-ID')], ['unassigned', _('Report 0x00ff')]], cost: 'LIVE' },
			{ key: 'ODI_LASER_UNVERIFIED', label: _('Allow unverified laser'), type: 'flag', cost: 'REBOOT' }
		]
	}
];

function inputId(key) {
	return 'odi-' + key;
}

function fieldCost(sec, f) {
	return f.cost || sec.cost || null;
}

/* The section badge: its own cost if set, else the most severe field cost. */
function sectionCost(sec) {
	if (sec.cost)
		return sec.cost;

	let worst = null;

	sec.fields.forEach(function(f) {
		const c = fieldCost(sec, f);

		if (c && (worst === null || COST_RANK[c] > COST_RANK[worst]))
			worst = c;
	});

	return worst;
}

function costBadge(cost) {
	if (!cost)
		return '';

	return E('span', {
		'class': 'label ' + (COST_CLASS[cost] || 'notice'),
		'style': 'margin-left:.5em; vertical-align:middle'
	}, cost);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	identityOn: false,

	load: function() {
		return Promise.all([
			fs.exec('/usr/sbin/odi-settings', [ 'get' ]).then(function(res) {
				try {
					return JSON.parse(res.stdout || '{}');
				} catch (e) {
					return {};
				}
			}).catch(function() {
				return {};
			}),
			fs.read('/proc/odi_gpon/status').catch(function() {
				return '';
			}),
			fs.stat(IDENTITY_FLAG).then(function() {
				return true;
			}).catch(function() {
				return false;
			})
		]);
	},

	render: function(data) {
		const values = data[0] || {};
		const status = data[1] || '';
		const identityOn = !!data[2];
		const nodes = [
			E('h2', {}, _('ODI XPON / OMCI')),
			E('div', { 'class': 'cbi-section' }, [
				E('p', { 'class': 'cbi-section-descr' },
					_('Reads and writes the odi-oss config store through /etc/scripts/flash. ' +
					  'Identity, OMCI and VLAN changes call apply.sh; the OMCI reload may interrupt service briefly.')),
				E('pre', {
					'style': 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0'
				}, status || _('XPON driver status unavailable (is odi_gpon loaded?)'))
			])
		];

		this.identityOn = identityOn;

		SECTIONS.forEach(function(sec) {
			const hasGated = sec.fields.some(function(f) { return !!f.gated; });
			const gateNote = (hasGated && !identityOn)
				? _('Override fields are locked. Create %s on the router to send them.').format(IDENTITY_FLAG)
				: '';

			const rows = sec.fields.map(function(f) {
				const locked = !!f.gated && !identityOn;
				const disabled = locked ? 'disabled' : null;
				const cost = fieldCost(sec, f);
				let widget;

				if (f.type === 'select') {
					widget = E('select', {
						'id': inputId(f.key),
						'class': 'cbi-input-select',
						'disabled': disabled
					},
						f.options.map(function(o) {
							return E('option', {
								'value': o[0],
								'selected': (values[f.key] === o[0]) ? 'selected' : null
							}, o[1]);
						}));
				}
				else if (f.type === 'flag') {
					widget = E('input', {
						'id': inputId(f.key),
						'type': 'checkbox',
						'checked': (values[f.key] === '1') ? 'checked' : null,
						'disabled': disabled
					});
				}
				else {
					widget = E('input', {
						'id': inputId(f.key),
						'type': (f.type === 'password') ? 'password' : 'text',
						'class': 'cbi-input-text',
						'value': values[f.key] || '',
						'disabled': disabled
					});
				}

				return E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': inputId(f.key) }, [
						f.label,
						costBadge(cost)
					]),
					E('div', { 'class': 'cbi-value-field' }, [
						widget,
						f.help ? E('div', { 'class': 'cbi-value-description' }, f.help) : ''
					])
				]);
			});

			nodes.push(E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, [ sec.title, costBadge(sectionCost(sec)) ]),
				sec.note ? E('p', { 'class': 'cbi-section-descr' }, sec.note) : '',
				gateNote ? E('p', { 'class': 'cbi-section-descr' }, gateNote) : '',
				E('div', { 'class': 'cbi-section-node' }, rows)
			]));
		});

		nodes.push(E('div', { 'class': 'cbi-page-actions' }, [
			E('button', {
				'class': 'cbi-button cbi-button-apply',
				'click': ui.createHandlerFn(this, 'handleSubmit')
			}, _('Save & Apply')),
			' ',
			E('button', {
				'class': 'cbi-button cbi-button-reset',
				'click': function() { location.reload(); }
			}, _('Reset'))
		]));

		return E('div', { 'class': 'cbi-map' }, nodes);
	},

	handleSubmit: function() {
		const self = this;
		const args = [ 'set' ];

		SECTIONS.forEach(function(sec) {
			sec.fields.forEach(function(f) {
				const node = document.getElementById(inputId(f.key));
				let value;

				if (!node)
					return;

				/* Override fields are only sent while the flag file exists. */
				if (f.gated && !self.identityOn)
					return;

				if (f.type === 'flag')
					value = node.checked ? '1' : '0';
				else
					value = node.value || '';

				args.push(f.key + '=' + value);
			});
		});

		return fs.exec('/usr/sbin/odi-settings', args).then(function(res) {
			const ok = (res.code === 0);
			const text = ok
				? _('Saved. Live and OMCI changes were applied; REBOOT and STORED keys are not active until their condition is met.')
				: _('Apply failed: ') + (res.stderr || res.stdout || res.code);

			ui.addNotification(null, E('p', {}, text), ok ? 'info' : 'danger');

			if (ok)
				window.setTimeout(function() { location.reload(); }, 1200);
		}).catch(function(err) {
			ui.addNotification(null, E('p', {}, _('Apply failed: ') + err), 'danger');
		});
	}
});
