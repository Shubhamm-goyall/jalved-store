(() => {
	const dialog = document.getElementById('command-menu');
	const trigger = document.getElementById('command-trigger');
	const input = document.getElementById('command-input');
	if (!(dialog instanceof HTMLDialogElement) || !(input instanceof HTMLInputElement)) return;
	const filter = () => {
		const query = input.value.trim().toLowerCase();
		const tokens = query.split(/\s+/).filter(Boolean);
		let visible = 0;
		dialog.querySelectorAll('[data-command]').forEach((node) => {
			const haystack = node.dataset.command || '';
			const show = !tokens.length || tokens.every((token) => haystack.includes(token));
			node.hidden = !show;
			if (show) visible += 1;
		});
		dialog.querySelectorAll('.command-section').forEach((section) => {
			section.hidden = !section.querySelector('[data-command]:not([hidden])');
		});
		const empty = dialog.querySelector('.command-empty');
		if (empty instanceof HTMLElement) empty.style.display = visible ? 'none' : 'block';
	};
	const open = () => {
		dialog.showModal();
		input.value = '';
		filter();
		requestAnimationFrame(() => input.focus());
	};
	trigger?.addEventListener('click', open);
	input.addEventListener('input', filter);
	dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
	document.addEventListener('keydown', (event) => {
		if (event.key === 'Escape' && dialog.open) {
			event.preventDefault();
			dialog.close();
			trigger?.focus();
			return;
		}
		const tag = document.activeElement?.tagName;
		if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag || '')) {
			event.preventDefault();
			open();
		}
	});
	const period = document.getElementById('global-period');
	const fields = document.querySelector('[data-date-fields]');
	if (period instanceof HTMLSelectElement && fields instanceof HTMLElement) {
		const syncDates = () => {
			const custom = period.value === 'custom';
			fields.hidden = !custom;
			fields.querySelectorAll('input').forEach((field) => { field.required = custom; });
		};
		period.addEventListener('change', syncDates);
		syncDates();
	}
})();

// Keep slow full-page navigations understandable without prefetching (which
// would double D1 reads). The current page remains visible and usable until the
// next response is ready; this indicator simply makes the in-flight state clear.
(function () {
	var status = document.getElementById('studio-navigation-status');
	var title = document.getElementById('studio-navigation-title');
	var detail = document.getElementById('studio-navigation-detail');
	var slowTimer = 0;
	if (!status || !title || !detail) return;
	var start = function (label) {
		window.clearTimeout(slowTimer);
		title.textContent = label || 'Loading workspace…';
		detail.textContent = 'Reading the latest available snapshot.';
		status.hidden = false;
		document.documentElement.dataset.navigation = 'loading';
		slowTimer = window.setTimeout(function () {
			title.textContent = 'The source is taking longer than usual';
			detail.textContent = 'The current page is safe. A bounded retry or saved snapshot is being used.';
		}, 3500);
	};
	var clear = function () {
		window.clearTimeout(slowTimer);
		status.hidden = true;
		delete document.documentElement.dataset.navigation;
	};
	document.addEventListener('click', function (event) {
		if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		var target = event.target;
		var link = target instanceof Element ? target.closest('a[href]') : null;
		if (!link || link.target || link.hasAttribute('download')) return;
		var url;
		try { url = new URL(link.href, window.location.href); } catch (_) { return; }
		if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search && url.hash)) return;
		start('Opening ' + (link.textContent || 'workspace').trim().replace(/\s+/g, ' ').slice(0, 48) + '…');
	});
	document.addEventListener('submit', function () { start('Applying changes…'); });
	window.addEventListener('pageshow', clear);
	window.JVStudioNavigation = { start: start, clear: clear };
})();

// Reporting-timezone selects submit as soon as a zone is chosen. CSP forbids
// inline handlers, and the <noscript> fallback keeps a Save button available.
(function () {
	document.querySelectorAll('[data-tz-form]').forEach(function (form) {
		var select = form.querySelector('select[name="timezone"]');
		if (!select) return;
		select.addEventListener('change', function () {
			// Submit BEFORE disabling. A disabled control is omitted from the
			// entry list, so disabling first posted an empty `timezone` and the
			// API rejected every change with invalid_fields. Disabling after
			// submit() still blocks a second pick during the navigation.
			if (window.JVStudioNavigation) window.JVStudioNavigation.start('Updating reporting timezone…');
			form.submit();
			select.disabled = true;
		});
	});
})();

// The mobile all-tabs menu closes when the user taps outside it. Native
// <details> keeps this usable without JavaScript; this is only a convenience.
(function () {
	var menu = document.querySelector('.mobile-workspace-menu');
	if (!(menu instanceof HTMLDetailsElement)) return;
	document.addEventListener('click', function (event) {
		if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
	});
})();
