'use strict';
'require view';
'require fs';
'require ui';
'require dom';

/*
 * XPON firmware page. Wraps /usr/sbin/odi-firmware:
 *   status | commit | cancel | flash <tar-on-device>
 *
 * A tar can be uploaded from the browser ("Browse and upload", which uses
 * ui.uploadFile into UPLOAD_PATH) or copied to the router by other means,
 * for example scp, and then flashed from its path.
 */

const FW = '/usr/sbin/odi-firmware';
const DEFAULT_TAR = '/tmp/firmware.tar';
const UPLOAD_PATH = '/tmp/firmware.tar';
const TAR_PATTERN = /^\/tmp\/[^\/]+\.tar$/;
const BACKUP = '/tmp/odi-backup.tar.gz';
const BACKUP_NAME = 'odi-backup.tar.gz';
const RESTORE = '/tmp/odi-restore.tar.gz';
const SAFE = '/etc/scripts/safe-mode.sh';

function downloadFile(path, name) {
	return fs.read_direct(path, 'blob').then(function(blob) {
		if (!blob || !blob.size)
			throw new Error(_('the backup file is empty'));

		const url = URL.createObjectURL(blob);
		const link = E('a', { 'href': url, 'download': name, 'style': 'display:none' });

		document.body.appendChild(link);
		link.click();
		link.remove();

		window.setTimeout(function() { URL.revokeObjectURL(url); }, 10000);
	});
}

const STATUS_LABELS = [
	[ 'running', _('Running slot') ],
	[ 'committed', _('Committed slot') ],
	[ 'tryactive', _('Trial slot (2 = none)') ],
	[ 'next', _('Next boot slot') ],
	[ 'inactive', _('Inactive slot') ],
	[ 'trial', _('Trial pending') ],
	[ 'can_commit', _('Commit possible') ]
];

function run(args) {
	return fs.exec(FW, args).then(function(res) {
		const stdout = res.stdout || '';
		const stderr = res.stderr || '';

		return {
			code: res.code,
			stdout: stdout,
			text: (stdout + stderr).trim()
		};
	}).catch(function(err) {
		return {
			code: -1,
			stdout: '',
			text: _('Backend missing or not executable (%s): ').format(FW) + ((err && err.message) || err)
		};
	});
}

function loadStatus() {
	return run([ 'status' ]).then(function(r) {
		if (r.code !== 0)
			return { error: r.text || _('exit code %d').format(r.code) };

		try {
			return { data: JSON.parse(r.stdout || '{}') };
		}
		catch (e) {
			return { error: _('odi-firmware returned invalid JSON: ') + e.message };
		}
	});
}

function loadSafe() {
	return fs.exec(SAFE, [ 'status' ]).then(function(res) {
		if (res.code !== 0)
			return { error: ((res.stderr || res.stdout || '').trim() || _('exit code %d').format(res.code)) };

		const data = {};

		String(res.stdout || '').split('\n').forEach(function(line) {
			const i = line.indexOf('=');

			if (i > 0)
				data[line.slice(0, i)] = line.slice(i + 1);
		});

		return { data: data };
	}).catch(function(err) {
		return { error: _('safe-mode.sh is not available: ') + ((err && err.message) || err) };
	});
}

function yesNo(v) {
	return (v === true || v === 1 || v === '1') ? _('yes') : _('no');
}

function statusTable(d) {
	const rows = STATUS_LABELS.map(function(l) {
		let v = d[l[0]];

		if (l[0] === 'trial' || l[0] === 'can_commit')
			v = yesNo(v);
		else if (v === undefined || v === null || v === '')
			v = '-';

		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'width:40%' }, l[1]),
			E('td', { 'class': 'td left' }, String(v))
		]);
	});

	const versions = d.versions || {};
	const versionRows = Object.keys(versions).sort().map(function(slot) {
		return E('tr', { 'class': 'tr' }, [
			E('td', { 'class': 'td left', 'style': 'width:40%' }, _('Slot %s version').format(slot)),
			E('td', { 'class': 'td left' }, String(versions[slot] || '-'))
		]);
	});

	if (!versionRows.length)
		versionRows.push(E('tr', { 'class': 'tr placeholder' }, [
			E('td', { 'class': 'td left' }, _('No version information'))
		]));

	return [
		E('table', { 'class': 'table' }, rows),
		E('h4', {}, _('Slot versions')),
		E('table', { 'class': 'table' }, versionRows)
	];
}

function confirmThen(message, fn) {
	ui.showModal(_('Confirm'), [
		E('p', {}, message),
		E('div', { 'class': 'right' }, [
			E('button', { 'class': 'cbi-button', 'click': ui.hideModal }, _('Cancel')),
			' ',
			E('button', {
				'class': 'cbi-button cbi-button-negative',
				'click': function() {
					ui.hideModal();
					return fn();
				}
			}, _('Continue'))
		])
	]);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return loadStatus();
	},

	render: function(initial) {
		const statusBox = E('div', {});
		const output = E('div', {});
		const commitBtn = E('button', { 'class': 'cbi-button cbi-button-apply' }, _('Commit current'));
		const cancelBtn = E('button', { 'class': 'cbi-button cbi-button-reset' }, _('Cancel trial'));
		const flashBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Flash trial'));
		const refreshBtn = E('button', { 'class': 'cbi-button' }, _('Refresh'));
		const uploadBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Browse and upload'));
		const uploadState = E('div', { 'class': 'cbi-section-descr' }, '');
		const backupState = E('div', { 'class': 'cbi-section-descr' }, '');
		const backupBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Create and download backup'));
		const restoreUploadBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Upload backup'));
		const restoreBtn = E('button', { 'class': 'cbi-button cbi-button-negative' }, _('Restore uploaded backup'));
		restoreBtn.disabled = true;
		const safeBox = E('div', {});
		const safeAckBtn = E('button', { 'class': 'cbi-button cbi-button-reset' }, _('Acknowledge safe mode'));
		const pathInput = E('input', {
			'id': 'odi-fw-path',
			'type': 'text',
			'class': 'cbi-input-text',
			'value': DEFAULT_TAR,
			'style': 'width:30em'
		});

		function setUploadState(text) {
			dom.content(uploadState, text);
		}

		/*
		 * ui.uploadFile opens the file picker and shows LuCI's own transfer
		 * dialog while the file is sent, so the upload progress itself is
		 * shown there. This page reports the outcome, verifies the file on
		 * the router, and fills in the path.
		 */
		uploadBtn.addEventListener('click', function() {
			setUploadState(_('Choose a .tar file to upload to %s.').format(UPLOAD_PATH));

			/* ui.uploadFile opens the picker and its own progress modal; it
			 * rejects with an Error when Cancel is pressed. */
			return ui.uploadFile(UPLOAD_PATH).then(function() {
				return fs.stat(UPLOAD_PATH).then(function(st) {
					pathInput.value = UPLOAD_PATH;
					setUploadState(_('Uploaded %s (%d bytes). Flash it as a trial below.').format(UPLOAD_PATH, st.size));
					ui.addNotification(null, E('p', {},
						_('Firmware uploaded to %s.').format(UPLOAD_PATH)), 'info');
				}).catch(function(err) {
					const msg = _('Upload finished, but %s could not be read: ').format(UPLOAD_PATH) + ((err && err.message) || err);
					setUploadState(msg);
					ui.addNotification(null, E('p', {}, msg), 'danger');
				});
			}).catch(function(err) {
				if (err && /cancel/i.test(err.message || '')) {
					setUploadState(_('Upload cancelled.'));
					return;
				}

				const msg = _('Upload failed: ') + ((err && err.message) || err);
				setUploadState(msg);
				ui.addNotification(null, E('p', {}, msg), 'danger');
			});
		});

		function showOutput(label, r) {
			const ok = (r.code === 0);

			dom.content(output, [
				E('h4', {}, label + ' — ' + (ok ? _('ok') : _('failed (exit %d)').format(r.code))),
				E('pre', {
					'style': 'white-space:pre-wrap; max-height:20em; overflow:auto; margin:0'
				}, r.text || _('(no output)'))
			]);
		}

		function applyStatus(r) {
			const d = r && r.data;

			if (r.error) {
				dom.content(statusBox, E('div', { 'class': 'alert-message warning' }, r.error));
			}
			else {
				dom.content(statusBox, statusTable(d));
			}

			commitBtn.disabled = !(d && d.can_commit);
			cancelBtn.disabled = !(d && d.trial);
			flashBtn.disabled = !d;
		}

		function refresh() {
			return loadStatus().then(applyStatus);
		}

		function doAction(label, args) {
			return run(args).then(function(r) {
				showOutput(label, r);

				if (r.code !== 0)
					ui.addNotification(null, E('p', {}, label + ': ' + (r.text || r.code)), 'danger');

				return refresh();
			});
		}

		commitBtn.addEventListener('click', function() {
			confirmThen(_('Commit the running firmware as the committed image?'), function() {
				return doAction(_('Commit current'), [ 'commit' ]);
			});
		});

		cancelBtn.addEventListener('click', function() {
			confirmThen(_('Cancel the trial and return to the committed image on next boot?'), function() {
				return doAction(_('Cancel trial'), [ 'cancel' ]);
			});
		});

		flashBtn.addEventListener('click', function() {
			const path = pathInput.value.trim();

			if (!TAR_PATTERN.test(path)) {
				ui.addNotification(null, E('p', {},
					_('The firmware path must be an absolute path to a .tar file in /tmp, for example %s.').format(DEFAULT_TAR)),
					'danger');
				return;
			}

			confirmThen(_('Flash %s as a trial image? It stays a trial until committed.').format(path), function() {
				return doAction(_('Flash trial'), [ 'flash', path ]);
			});
		});

		function refreshSafe() {
			return loadSafe().then(function(r) {
				if (r.error) {
					dom.content(safeBox, E('div', { 'class': 'alert-message warning' }, r.error));
					safeAckBtn.disabled = true;
					return;
				}

				const d = r.data;
				const active = d.safe_mode_boot === '1';
				const rows = [
					[ _('Safe-mode boot'), active ? _('yes') : _('no') ],
					[ _('Cause'), d.cause || '-' ],
					[ _('Boot number'), d.boot || '-' ],
					[ _('Short boots before this one'), d.short_before !== undefined ? d.short_before + ' / ' + (d.limit || '-') : '-' ],
					[ _('Stored login'), d.login || '-' ],
					[ _('Boot counter'), d.boot_count !== undefined ? d.boot_count : '-' ],
					[ _('Watchdog-reset counter'), d.wdt_count !== undefined ? d.wdt_count : '-' ]
				];

				dom.content(safeBox, [
					active
						? E('div', { 'class': 'alert-message warning' },
							_('Safe mode is active for this boot: the PON is off and the host port runs Fiber 1G. The stored identity and service VLANs are preserved. Acknowledge it, then reboot to return to the saved configuration.'))
						: E('p', { 'class': 'cbi-section-descr' },
							_('Five short SFP power cycles (plug in, wait under 60 s, pull; repeat) make the next boot a safe-mode boot. Only the SFP power cycle counts; unplugging just the fibre does not reboot the stick. This is recovery, not a factory reset: GPON_SN, the PLOAM password, the MAC and the service VLANs are preserved.')),
					E('table', { 'class': 'table' }, rows.map(function(row) {
						return E('tr', { 'class': 'tr' }, [
							E('td', { 'class': 'td left', 'style': 'width:40%' }, row[0]),
							E('td', { 'class': 'td left' }, row[1])
						]);
					}))
				]);

				safeAckBtn.disabled = !active;
			});
		}

		safeAckBtn.addEventListener('click', function() {
			confirmThen(_('Acknowledge the safe mode? This removes the flag; reboot to return to the stored configuration.'), function() {
				return fs.exec(SAFE, [ 'ack' ]).then(function(res) {
					if (res.code !== 0)
						ui.addNotification(null, E('p', {},
							_('Acknowledge failed: ') + ((res.stderr || res.stdout || '').trim() || res.code)), 'danger');
					else
						ui.addNotification(null, E('p', {}, _('Safe mode acknowledged.')), 'info');

					return refreshSafe();
				});
			});
		});

		refreshSafe();

		backupBtn.addEventListener('click', function() {
			backupBtn.disabled = true;
			dom.content(backupState, _('Creating the configuration backup...'));

			return run([ 'backup' ]).then(function(r) {
				if (r.code !== 0) {
					dom.content(backupState, E('div', { 'class': 'alert-message warning' },
						_('Backup failed: ') + (r.text || r.code)));
					return;
				}

				let info = {};

				try {
					info = JSON.parse(r.stdout || '{}');
				}
				catch (e) {
					info = {};
				}

				const file = info.file || BACKUP;

				return downloadFile(file, BACKUP_NAME).then(function() {
					dom.content(backupState, _('Downloaded %s (%s bytes).').format(
						file, info.bytes !== undefined ? info.bytes : '?'));
				});
			}).catch(function(err) {
				dom.content(backupState, E('div', { 'class': 'alert-message warning' },
					_('Backup failed: ') + ((err && err.message) || err)));
			}).then(function() {
				backupBtn.disabled = false;
			});
		});

		restoreUploadBtn.addEventListener('click', function() {
			restoreUploadBtn.disabled = true;
			dom.content(backupState, _('Choose a backup tar.gz to upload to %s.').format(RESTORE));

			return ui.uploadFile(RESTORE).then(function() {
				return fs.stat(RESTORE).then(function(st) {
					dom.content(backupState, _('Uploaded %s (%d bytes). Confirm the restore below.').format(RESTORE, st.size));
					restoreBtn.disabled = false;
				});
			}).catch(function(err) {
				if (err && /cancel/i.test(err.message || '')) {
					dom.content(backupState, _('Upload cancelled.'));
					return;
				}

				dom.content(backupState, E('div', { 'class': 'alert-message warning' },
					_('Upload failed: ') + ((err && err.message) || err)));
			}).then(function() {
				restoreUploadBtn.disabled = false;
			});
		});

		restoreBtn.addEventListener('click', function() {
			confirmThen(_('Restore the uploaded backup? This overwrites the odi store and /etc/config. Reboot afterwards to apply it.'), function() {
				return doAction(_('Restore configuration'), [ 'restore', RESTORE ]).then(function() {
					dom.content(backupState, _('Restore finished. Reboot the stick to use the restored configuration.'));
					restoreBtn.disabled = true;
				});
			});
		});

		refreshBtn.addEventListener('click', function() {
			refresh();
		});

		applyStatus(initial || { error: _('No status yet') });

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('XPON Firmware')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Status')),
				statusBox,
				E('div', { 'class': 'cbi-page-actions' }, [ refreshBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Commit or cancel')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Commit makes the running trial image permanent. Cancel drops a pending trial.')),
				E('div', { 'class': 'cbi-page-actions' }, [ commitBtn, ' ', cancelBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Flash a trial image')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Upload a firmware tar from this browser, or copy it to the router first, ' +
					  'for example: scp firmware.tar root@<router>:/tmp/firmware.tar. Then flash it from the path below.')),
				E('div', { 'class': 'cbi-page-actions' }, [ uploadBtn ]),
				uploadState,
				E('div', { 'class': 'cbi-value' }, [
					E('label', { 'class': 'cbi-value-title', 'for': 'odi-fw-path' }, _('Tar path on device')),
					E('div', { 'class': 'cbi-value-field' }, [ pathInput ])
				]),
				E('div', { 'class': 'cbi-page-actions' }, [ flashBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Recovery / safe mode')),
				safeBox,
				E('div', { 'class': 'cbi-page-actions' }, [ safeAckBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Backup and restore')),
				E('p', { 'class': 'cbi-section-descr' },
					_('The backup is a sysupgrade tar.gz of /var/config (the odi store: lastgood.xml, ' +
					  'identity.orig, confd.auth, dropbear keys and OMCI options) and /etc/config. ' +
					  'Treat it as secret. Restore overwrites both; reboot afterwards to apply it.')),
				E('div', { 'class': 'cbi-page-actions' }, [ backupBtn ]),
				E('div', { 'class': 'cbi-page-actions' }, [ restoreUploadBtn, ' ', restoreBtn ]),
				backupState
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Output')),
				output
			])
		]);
	}
});
