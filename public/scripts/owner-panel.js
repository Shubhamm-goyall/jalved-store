(function () {
	'use strict';

	function output(id, message, ok) {
		var node = document.getElementById(id);
		if (!node) return;
		node.textContent = message || '';
		node.classList.toggle('ok-text', !!ok);
		node.classList.toggle('error-text', ok === false);
	}

	function busy(button, active) {
		if (!button) return;
		button.disabled = active;
	}

	function nimbus(action, form) {
		var body = form || new FormData();
		body.set('action', action);
		return fetch('/api/owner/nimbus', { method: 'POST', body: body })
			.then(function (response) {
				return response.json().catch(function () { return { ok: false, error: 'HTTP ' + response.status }; });
			})
			.then(function (result) {
				if (!result.ok) throw new Error(result.error || 'Nimbus action failed.');
				return result;
			});
	}

	function fillWarehouses(rows, pickupValue, rtoValue) {
		var pickup = document.getElementById('account-pickup');
		var rto = document.getElementById('account-rto');
		[pickup, rto].forEach(function (select, index) {
			select.textContent = '';
			var first = document.createElement('option');
			first.value = '';
			first.textContent = index === 0 ? 'Select pickup warehouse' : 'Same as pickup';
			select.appendChild(first);
			(rows || []).forEach(function (warehouse) {
				var option = document.createElement('option');
				option.value = String(warehouse.id || '');
				option.textContent = (warehouse.name || 'Warehouse') + (warehouse.pincode ? ' · ' + warehouse.pincode : '') + ' · ID ' + warehouse.id;
				if (option.value === (index === 0 ? pickupValue : rtoValue)) option.selected = true;
				select.appendChild(option);
			});
		});
	}

	var editor = document.getElementById('account-editor');
	var form = document.getElementById('account-form');
	var pickupWanted = '';
	var rtoWanted = '';

	function openEditor(data) {
		form.reset();
		webhookSecret.type = 'password';
		document.getElementById('account-id').value = data.id || '';
		document.getElementById('account-name').value = data.name || '';
		document.getElementById('account-active').checked = data.active !== '0';
		document.getElementById('account-default').checked = data.default === '1';
		document.getElementById('account-editor-title').textContent = data.id ? 'Edit Nimbus account' : 'Add Nimbus account';
		document.getElementById('account-api-key').required = !data.id;
		pickupWanted = data.pickup || '';
		rtoWanted = data.rto || '';
		fillWarehouses([], pickupWanted, rtoWanted);
		editor.hidden = false;
		editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
		output('account-output', data.id ? 'Fetch warehouses to confirm or change the saved locations.' : 'Enter the API key, then fetch warehouses.', true);
	}

	document.getElementById('new-account').addEventListener('click', function () { openEditor({}); });
	document.getElementById('close-account-editor').addEventListener('click', function () { editor.hidden = true; });
	document.querySelectorAll('[data-edit-account]').forEach(function (button) {
		button.addEventListener('click', function () {
			openEditor({
				id: button.dataset.id,
				name: button.dataset.name,
				pickup: button.dataset.pickup,
				rto: button.dataset.rto,
				active: button.dataset.active,
				default: button.dataset.default
			});
		});
	});

	document.getElementById('fetch-account-warehouses').addEventListener('click', function (event) {
		var button = event.currentTarget;
		busy(button, true);
		output('account-output', 'Connecting to Nimbus and fetching warehouses…', true);
		nimbus('fetch-warehouses', new FormData(form)).then(function (result) {
			fillWarehouses(result.warehouses, pickupWanted, rtoWanted);
			output('account-output', (result.warehouses || []).length + ' warehouses loaded.', true);
		}).catch(function (error) {
			output('account-output', error.message, false);
		}).finally(function () { busy(button, false); });
	});

	form.addEventListener('submit', function (event) {
		event.preventDefault();
		if (!form.reportValidity()) return;
		var button = document.getElementById('save-account');
		busy(button, true);
		output('account-output', 'Validating and saving the account…', true);
		nimbus('save-account', new FormData(form)).then(function () {
			output('account-output', 'Account saved. Reloading…', true);
			window.location.reload();
		}).catch(function (error) {
			output('account-output', error.message, false);
		}).finally(function () { busy(button, false); });
	});

	var generate = document.getElementById('generate-webhook-secret');
	var webhookSecret = document.getElementById('account-webhook-secret');
	generate.addEventListener('click', function () {
		var bytes = new Uint8Array(32);
		crypto.getRandomValues(bytes);
		webhookSecret.value = Array.prototype.map.call(bytes, function (byte) { return byte.toString(16).padStart(2, '0'); }).join('');
		webhookSecret.type = 'text';
		output('account-output', 'Webhook secret generated. Copy it now and paste the same value into Nimbus after saving.', true);
	});
	document.getElementById('copy-webhook-secret').addEventListener('click', function () {
		if (!webhookSecret.value) return output('account-output', 'Generate or enter a webhook secret first.', false);
		navigator.clipboard.writeText(webhookSecret.value).then(function () {
			output('account-output', 'Webhook secret copied.', true);
		}).catch(function () { output('account-output', 'Copy failed. Select the secret and copy it manually.', false); });
	});

	var importButton = document.getElementById('import-legacy');
	if (importButton) importButton.addEventListener('click', function () {
		if (!window.confirm('Import the currently configured Nimbus account and link existing Nimbus orders to it?')) return;
		busy(importButton, true);
		output('account-output', 'Importing the current account securely…', true);
		var body = new FormData();
		body.set('name', 'Primary Nimbus account');
		nimbus('import-legacy', body).then(function () { window.location.reload(); })
			.catch(function (error) { window.alert(error.message); busy(importButton, false); });
	});

	document.querySelectorAll('[data-test-account]').forEach(function (button) {
		button.addEventListener('click', function () {
			busy(button, true);
			var body = new FormData();
			body.set('account_id', button.dataset.testAccount);
			nimbus('test-account', body).then(function (result) {
				window.alert('Connected. ' + (result.warehouses || []).length + ' warehouses visible.');
			}).catch(function (error) { window.alert(error.message); }).finally(function () { busy(button, false); });
		});
	});

	document.querySelectorAll('[data-test-webhook]').forEach(function (button) {
		button.addEventListener('click', function () {
			busy(button, true);
			var body = new FormData();
			body.set('account_id', button.dataset.testWebhook);
			nimbus('test-webhook', body).then(function (result) {
				window.alert(result.message || 'Webhook test passed.');
			}).catch(function (error) { window.alert(error.message); }).finally(function () { busy(button, false); });
		});
	});

	document.querySelectorAll('[data-delete-account]').forEach(function (button) {
		button.addEventListener('click', function () {
			if (!window.confirm('Delete “' + button.dataset.accountName + '”? Accounts used by products or orders cannot be deleted.')) return;
			busy(button, true);
			var body = new FormData();
			body.set('account_id', button.dataset.deleteAccount);
			nimbus('delete-account', body).then(function () { window.location.reload(); })
				.catch(function (error) { window.alert(error.message); busy(button, false); });
		});
	});

	var saveRoutes = document.getElementById('save-routes');
	saveRoutes.addEventListener('click', function () {
		var routes = {};
		document.querySelectorAll('[data-product-route]').forEach(function (select) {
			if (select.value) routes[select.dataset.productRoute] = select.value;
		});
		var body = new FormData();
		body.set('routes', JSON.stringify(routes));
		busy(saveRoutes, true);
		output('routes-output', 'Saving product assignments…', true);
		nimbus('save-routes', body).then(function (result) {
			output('routes-output', result.assigned + ' product-specific assignments saved. All others use the default account.', true);
		}).catch(function (error) {
			output('routes-output', error.message, false);
		}).finally(function () { busy(saveRoutes, false); });
	});

	function ownerAction(action, body) {
		return fetch('/api/owner/actions/' + action, { method: 'POST', body: body || new FormData() })
			.then(function (response) {
				return response.json().catch(function () { return { ok: false, error: 'HTTP ' + response.status }; });
			})
			.then(function (result) {
				if (result.ok === false) throw new Error(result.error || result.detail || 'Action failed.');
				return result;
			});
	}

	document.querySelectorAll('[data-owner-action]').forEach(function (button) {
		button.addEventListener('click', function () {
			var action = button.dataset.ownerAction;
			var outputId = action === 'cashfree-reconcile' ? 'cashfree-output' : 'general-output';
			busy(button, true);
			output(outputId, 'Working…', true);
			ownerAction(action).then(function (result) {
				var message = action === 'cashfree-reconcile'
					? (result.succeeded || 0) + ' verified order(s); ' + (result.failed || 0) + ' remain open.'
					: action === 'nimbus-retry'
						? (result.succeeded || 0) + '/' + (result.attempted || 0) + ' pushed.'
						: 'Test passed.';
				output(outputId, message, true);
			}).catch(function (error) { output(outputId, error.message, false); }).finally(function () { busy(button, false); });
		});
	});

	document.querySelectorAll('[data-backfill]').forEach(function (button) {
		button.addEventListener('click', function () {
			var dryRun = button.dataset.backfill;
			if (dryRun === '0' && !window.confirm('Populate historical statuses for the selected account?')) return;
			var body = new FormData();
			body.set('dry_run', dryRun);
			body.set('account_id', document.getElementById('backfill-account').value);
			busy(button, true);
			output('backfill-output', dryRun === '1' ? 'Reading Nimbus safely…' : 'Populating historical statuses…', true);
			ownerAction('nimbus-backfill', body).then(function (result) {
				output('backfill-output', (result.matchedOrders || 0) + '/' + (result.historicalOrders || 0) + ' orders matched; ' + (dryRun === '1' ? (result.wouldUpdate || 0) + ' would update' : (result.updated || 0) + ' updated') + '; ' + (result.apiRequests || 0) + ' API requests.', true);
			}).catch(function (error) { output('backfill-output', error.message, false); }).finally(function () { busy(button, false); });
		});
	});

	document.getElementById('owner-logo-form').addEventListener('submit', function (event) {
		event.preventDefault();
		var submit = event.currentTarget.querySelector('button');
		busy(submit, true);
		output('logo-output', 'Uploading…', true);
		ownerAction('logo', new FormData(event.currentTarget)).then(function () {
			document.getElementById('owner-logo').src = '/api/logo?v=' + Date.now();
			output('logo-output', 'Logo updated.', true);
		}).catch(function (error) { output('logo-output', error.message, false); }).finally(function () { busy(submit, false); });
	});
})();
