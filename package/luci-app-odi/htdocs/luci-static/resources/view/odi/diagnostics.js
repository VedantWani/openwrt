'use strict';
'require view';
'require fs';
'require ui';
'require dom';

/*
 * XPON diagnostics page.
 *   Generate: runs `/usr/sbin/odi-diag bundle`, which writes BUNDLE and
 *             prints its path.
 *   Download: reads BUNDLE through LuCI's file RPC (fs.read_direct) and
 *             saves it with a temporary <a download> element.
 *
 * Nothing is faked. Backend failures, a missing bundle and read errors are
 * shown as they happen.
 */

const DIAG = '/usr/sbin/odi-diag';
const BUNDLE = '/tmp/odi-diag.tar.gz';
const DOWNLOAD_NAME = 'odi-diag.tar.gz';

function errorText(res) {
	return ((res.stderr || '') + (res.stdout || '')).trim() || _('exit code %d').format(res.code);
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return fs.stat(BUNDLE).then(function(st) {
			return (st && typeof st.size === 'number') ? st.size : null;
		}).catch(function() {
			return null;
		});
	},

	render: function(size) {
		const out = E('div', {});
		const info = E('div', {});
		const genBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Generate diagnostics'));
		const dlBtn = E('button', { 'class': 'cbi-button cbi-button-action' }, _('Download'));

		function showError(msg) {
			dom.content(out, E('div', { 'class': 'alert-message warning' }, msg));
		}

		function showBundle(bytes) {
			dom.content(info, (bytes === null)
				? E('p', { 'class': 'cbi-section-descr' }, _('No diagnostics bundle yet.'))
				: E('p', {}, _('Bundle ready: %s (%d bytes).').format(BUNDLE, bytes)));

			dlBtn.disabled = (bytes === null);
		}

		genBtn.addEventListener('click', function() {
			genBtn.disabled = true;
			dlBtn.disabled = true;
			dom.content(out, E('p', {}, _('Generating diagnostics bundle...')));

			return fs.exec(DIAG, [ 'bundle' ]).then(function(res) {
				if (res.code !== 0) {
					showError(_('odi-diag bundle failed: ') + errorText(res));
					return;
				}

				const printed = (res.stdout || '').trim().split('\n').pop() || BUNDLE;

				return fs.stat(BUNDLE).then(function(st) {
					dom.content(out, E('p', {}, _('Bundle created at %s.').format(printed)));
					showBundle(st.size);
				}).catch(function(err) {
					showError(_('odi-diag reported success but %s is not readable: ').format(BUNDLE) +
						((err && err.message) || err));
				});
			}).catch(function(err) {
				showError(_('odi-diag is not available (is odi-tools installed?): ') + ((err && err.message) || err));
			}).then(function() {
				genBtn.disabled = false;
			});
		});

		dlBtn.addEventListener('click', function() {
			dlBtn.disabled = true;

			return fs.read_direct(BUNDLE, 'blob').then(function(blob) {
				if (!blob || !blob.size)
					throw new Error(_('the bundle is empty'));

				const url = URL.createObjectURL(blob);
				const link = E('a', { 'href': url, 'download': DOWNLOAD_NAME, 'style': 'display:none' });

				document.body.appendChild(link);
				link.click();
				link.remove();

				window.setTimeout(function() { URL.revokeObjectURL(url); }, 10000);
				dlBtn.disabled = false;
			}).catch(function(err) {
				ui.addNotification(null, E('p', {}, _('Download failed: ') + ((err && err.message) || err)), 'danger');
				dlBtn.disabled = false;
			});
		});

		showBundle(size);

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', {}, _('XPON Diagnostics')),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Bundle')),
				E('p', { 'class': 'cbi-section-descr' },
					_('Runs odi-diag bundle, which writes %s. Generate it again after changing settings so the download reflects the current state.').format(BUNDLE)),
				info,
				E('div', { 'class': 'cbi-page-actions' }, [ genBtn, ' ', dlBtn ])
			]),
			E('div', { 'class': 'cbi-section' }, [
				E('h3', {}, _('Output')),
				out
			])
		]);
	}
});
