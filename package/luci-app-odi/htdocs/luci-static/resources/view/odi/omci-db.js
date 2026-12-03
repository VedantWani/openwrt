'use strict';
'require view';
'require fs';
'require dom';

/*
 * XPON OMCI database: read-only browser for every managed entity class the
 * stick's OMCI daemon holds (`omcli mib`), through /usr/sbin/odi-mib.
 *
 *   odi-mib classes    - class list with instance counts (on load / Read again)
 *   odi-mib class <id> - instances and attributes (only for the clicked class)
 *
 * No polling and no writes. MIB values come from the OLT, so they are always
 * passed to E()/dom.content() inside arrays: a bare string child would be
 * parsed as HTML.
 */

const HELPER = '/usr/sbin/odi-mib';

function query(args) {
	return fs.exec(HELPER, args).then(function(res) {
		let data;

		try {
			data = JSON.parse(res.stdout || '');
		}
		catch (e) {
			throw new Error((res.stderr || '').trim() || _('Invalid reply from %s (exit %d)').format(HELPER, res.code));
		}

		return data;
	}).catch(function(err) {
		return { ok: false, error: err.message || String(err) };
	});
}

function warning(text) {
	return E('div', { 'class': 'alert-message warning' }, [ text ]);
}

function note(text) {
	return E('p', { 'class': 'cbi-section-descr' }, [ text ]);
}

function matches(needle, haystack) {
	return !needle || haystack.toLowerCase().indexOf(needle) !== -1;
}

function hexId(n) {
	return '%d (0x%04x)'.format(n, n);
}

function attributeRow(attr) {
	const value = [ attr[1] ];

	if (attr[2])
		value.push(E('pre', { 'style': 'white-space:pre-wrap; margin:0' }, [ attr[2].join('\n') ]));

	return E('tr', { 'class': 'tr' }, [
		E('td', { 'class': 'td left', 'style': 'width:35%' }, [ attr[0] ]),
		E('td', { 'class': 'td left', 'style': 'font-family:monospace; word-break:break-all' }, value)
	]);
}

function instanceBlock(inst, open) {
	return E('details', { 'open': open ? '' : null, 'style': 'margin-bottom:.5em' }, [
		E('summary', { 'style': 'cursor:pointer' }, [ _('Instance %s').format(hexId(inst.entity)) ]),
		E('table', { 'class': 'table' }, inst.attributes.map(attributeRow))
	]);
}

function instanceText(inst) {
	return hexId(inst.entity) + '\n' + inst.attributes.map(function(a) {
		return a[0] + ' ' + a[1] + (a[2] ? ' ' + a[2].join(' ') : '');
	}).join('\n');
}

return view.extend({
	load: function() {
		return query([ 'classes' ]);
	},

	render: function(initial) {
		this.classes = initial;
		this.selected = null;
		this.detail = null;
		this.sequence = 0;

		this.classFilter = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Filter classes by number or name'),
			'style': 'width:100%',
			'input': L.bind(this.drawClasses, this)
		});
		this.instanceFilter = E('input', {
			'type': 'text',
			'class': 'cbi-input-text',
			'placeholder': _('Search instances, attributes, values'),
			'style': 'width:100%',
			'input': L.bind(this.drawInstances, this)
		});
		this.summaryNode = E('div');
		this.classNode = E('div', { 'style': 'max-height:70vh; overflow:auto' });
		this.titleNode = E('h3', {}, [ _('Instances') ]);
		this.instanceNode = E('div', { 'style': 'max-height:70vh; overflow:auto' });

		this.drawClasses();
		this.drawDetail();

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, [ _('XPON OMCI database') ]),
			E('div', { 'class': 'cbi-map-descr' }, [
				_('Read-only view of the managed entities held by the OMCI daemon: those the OLT provisioned and those the stick created itself. Nothing on this page changes the stick or the OLT. Values are shown as omcli prints them (mostly hexadecimal) and may include the serial number, LOID or passwords.')
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': L.bind(this.reload, this)
				}, [ _('Read again') ]),
				this.summaryNode
			]),
			E('div', { 'style': 'display:flex; flex-wrap:wrap; gap:1em; align-items:flex-start' }, [
				E('div', { 'class': 'cbi-section', 'style': 'flex:1 1 18em; min-width:0' }, [
					E('h3', {}, [ _('Classes') ]),
					this.classFilter,
					this.classNode
				]),
				E('div', { 'class': 'cbi-section', 'style': 'flex:3 1 28em; min-width:0' }, [
					this.titleNode,
					this.instanceFilter,
					this.instanceNode
				])
			])
		]);
	},

	reload: function(ev) {
		const button = ev.currentTarget;

		button.disabled = true;
		dom.content(this.summaryNode, [ note(_('Reading…')) ]);

		return query([ 'classes' ]).then(L.bind(function(data) {
			button.disabled = false;
			this.classes = data;
			this.drawClasses();

			if (this.selected !== null)
				return this.select(this.selected);
		}, this));
	},

	select: function(id) {
		const sequence = ++this.sequence;

		this.selected = id;
		this.detail = null;
		this.drawClasses();
		this.drawDetail();

		return query([ 'class', String(id) ]).then(L.bind(function(data) {
			/* a later click wins over a slower earlier reply */
			if (sequence !== this.sequence)
				return;

			this.detail = data;
			this.drawDetail();
		}, this));
	},

	drawClasses: function() {
		const data = this.classes;
		const list = data.classes || [];
		const needle = this.classFilter.value.trim().toLowerCase();
		const shown = list.filter(function(c) {
			return matches(needle, c.id + ' ' + c.name);
		});

		dom.content(this.summaryNode, [
			data.ok ? '' : warning(_('Class list incomplete: %s').format(data.error)),
			note(_('%d classes, %d instances').format(data.class_count || 0, data.instance_count || 0))
		]);

		const scroll = this.classNode.scrollTop;

		if (!shown.length) {
			dom.content(this.classNode, [ note(list.length ? _('No class matches the filter.') : _('No classes.')) ]);
			return;
		}

		dom.content(this.classNode, [
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, [
					E('th', { 'class': 'th left' }, [ _('Class') ]),
					E('th', { 'class': 'th left' }, [ _('Name') ]),
					E('th', { 'class': 'th right' }, [ _('Count') ])
				])
			].concat(shown.map(L.bind(function(c) {
				return E('tr', { 'class': 'tr' }, [
					E('td', { 'class': 'td left' }, [ String(c.id) ]),
					E('td', { 'class': 'td left' }, [
						E('button', {
							'class': 'btn cbi-button' + (c.id === this.selected ? ' cbi-button-positive' : ''),
							'click': L.bind(this.select, this, c.id)
						}, [ c.name ])
					]),
					E('td', { 'class': 'td right' }, [ String(c.instances) ])
				]);
			}, this))))
		]);

		this.classNode.scrollTop = scroll;
	},

	drawDetail: function() {
		const data = this.detail;
		let title = _('Instances');

		if (this.selected !== null) {
			title = _('Class %d').format(this.selected);

			if (data && data.name)
				title += ' ' + data.name + ' (' + _('%d instances').format(data.instance_count) + ')';
		}

		dom.content(this.titleNode, [ title ]);
		this.drawInstances();
	},

	drawInstances: function() {
		const data = this.detail;

		if (this.selected === null) {
			dom.content(this.instanceNode, [ note(_('Click a class to read its instances.')) ]);
			return;
		}

		if (!data) {
			dom.content(this.instanceNode, [ note(_('Reading…')) ]);
			return;
		}

		const list = data.instances || [];
		const needle = this.instanceFilter.value.trim().toLowerCase();
		const shown = list.filter(function(i) {
			return matches(needle, instanceText(i));
		});
		const nodes = [];

		if (!data.ok)
			nodes.push(warning(_('Read failed or incomplete: %s').format(data.error)));

		if (data.truncated)
			nodes.push(warning(_('Output truncated: %d of %d instances shown.').format(data.shown, data.instance_count)));

		if (!shown.length)
			nodes.push(note(list.length ? _('No instance matches the search.') : _('No instances.')));

		shown.forEach(function(inst) {
			nodes.push(instanceBlock(inst, shown.length <= 8));
		});

		dom.content(this.instanceNode, nodes);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
