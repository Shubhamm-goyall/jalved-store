(function () {
	'use strict';
	var studioBase = document.documentElement.getAttribute('data-studio-base') || '';
	var form = document.getElementById('product-create-form');
	if (!form) return;

	var variants = document.getElementById('product-variants');
	var addVariant = document.getElementById('add-product-variant');
	var title = document.getElementById('product-title');
	var slug = document.getElementById('product-slug');
	var images = document.getElementById('product-images');
	var preview = document.getElementById('product-image-preview');
	var submit = document.getElementById('create-product-submit');
	var selfTest = document.getElementById('product-upload-self-test');
	var output = document.getElementById('product-create-out');
	var slugEdited = false;
	var previewUrls = [];

	function slugify(value) {
		return String(value || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);
	}

	function say(message, ok, href) {
		output.textContent = message;
		output.style.color = ok ? 'var(--forest)' : 'var(--red)';
		if (href) {
			var link = document.createElement('a');
			link.href = href;
			link.target = '_blank';
			link.rel = 'noopener';
			link.textContent = ' Open storefront product →';
			link.style.textDecoration = 'underline';
			output.appendChild(link);
		}
	}

	function updateDiscount(row) {
		var price = Number(row.querySelector('[name="variant_price"]').value || 0);
		var mrp = Number(row.querySelector('[name="variant_mrp"]').value || 0);
		var note = row.querySelector('[data-discount]');
		note.textContent = mrp > price && price > 0 ? Math.round((1 - price / mrp) * 100) + '% discount' : 'No discount';
	}

	function refreshRemoveButtons() {
		var rows = variants.querySelectorAll('.variant-row');
		rows.forEach(function (row) {
			row.querySelector('[data-remove-variant]').disabled = rows.length === 1;
		});
	}

	function createVariant(index) {
		var row = document.createElement('div');
		row.className = 'variant-row';
		row.innerHTML =
			'<div class="field"><label>Variant name</label><input class="input" name="variant_title" required maxlength="80" value="' + (index === 0 ? 'Default Title' : 'Pack of ' + (index + 1)) + '"></div>' +
			'<div class="field"><label>Selling price</label><div class="price-input"><span>₹</span><input class="input" name="variant_price" type="number" min="0.01" step="0.01" required></div></div>' +
			'<div class="field"><label>MRP</label><div class="price-input"><span>₹</span><input class="input" name="variant_mrp" type="number" min="0.01" step="0.01" placeholder="Optional"></div><small data-discount>No discount</small></div>' +
			'<div class="field"><label>SKU</label><input class="input" name="variant_sku" maxlength="80" placeholder="Optional"></div>' +
			'<div class="field"><label>Weight (grams)</label><input class="input" name="variant_grams" type="number" min="0" step="1" value="0"></div>' +
			'<div class="field"><label>Availability</label><select class="input" name="variant_available"><option value="1">Available</option><option value="0">Unavailable</option></select></div>' +
			'<button class="variant-remove" type="button" data-remove-variant aria-label="Remove variant">×</button>';
		row.querySelector('[data-remove-variant]').addEventListener('click', function () { row.remove(); refreshRemoveButtons(); });
		row.querySelector('[name="variant_price"]').addEventListener('input', function () { updateDiscount(row); });
		row.querySelector('[name="variant_mrp"]').addEventListener('input', function () { updateDiscount(row); });
		variants.appendChild(row);
		refreshRemoveButtons();
	}

	title.addEventListener('input', function () { if (!slugEdited) slug.value = slugify(title.value); });
	slug.addEventListener('input', function () { slugEdited = slug.value.length > 0; slug.value = slugify(slug.value); });
	addVariant.addEventListener('click', function () {
		var count = variants.querySelectorAll('.variant-row').length;
		if (count >= 12) return say('A product can have up to 12 variants.', false);
		createVariant(count);
	});

	images.addEventListener('change', function () {
		previewUrls.forEach(URL.revokeObjectURL);
		previewUrls = [];
		preview.textContent = '';
		var files = Array.from(images.files || []);
		if (files.length > 8) say('Choose no more than 8 images.', false);
		files.slice(0, 8).forEach(function (file) {
			var url = URL.createObjectURL(file);
			previewUrls.push(url);
			var image = document.createElement('img');
			image.src = url;
			image.alt = file.name;
			preview.appendChild(image);
		});
	});

	form.addEventListener('submit', function (event) {
		event.preventDefault();
		if (!form.reportValidity()) return;
		var files = Array.from(images.files || []);
		if (files.length < 1 || files.length > 8) return say('Upload between 1 and 8 product images.', false);
		if (files.some(function (file) { return file.size > 5 * 1024 * 1024; })) return say('Each image must be 5 MB or smaller.', false);
		submit.disabled = true;
		say('Uploading images and creating the product…', true);
		fetch(studioBase + '/api/actions/product-create', { method: 'POST', body: new FormData(form) })
			.then(function (response) { return response.json().catch(function () { return { ok: false, detail: 'HTTP ' + response.status }; }); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false) throw new Error(payload.error || result.detail || 'Product creation failed.');
				say(payload.published ? 'Product created and published.' : 'Product saved as a draft.', true, payload.url ? 'https://jalveda.store' + payload.url : '');
			})
			.catch(function (error) { say(error.message || 'Product creation failed.', false); })
			.finally(function () { submit.disabled = false; });
	});

	if (selfTest) selfTest.addEventListener('click', function () {
		selfTest.disabled = true;
		say('Testing authenticated image upload and cleanup…', true);
		var binary = atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
		var bytes = new Uint8Array(binary.length);
		for (var index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
		var body = new FormData();
		body.set('dry_run', '1');
		body.set('title', 'Catalog Upload Self Test');
		body.set('slug', 'catalog-upload-self-test-' + Date.now());
		body.set('vendor', 'JalVed Store');
		body.append('variant_title', 'Default Title');
		body.append('variant_price', '1');
		body.append('variant_mrp', '');
		body.append('variant_sku', 'QA-SELF-TEST');
		body.append('variant_grams', '1');
		body.append('variant_available', '1');
		body.append('images', new File([bytes], 'catalog-self-test.png', { type: 'image/png' }));
		fetch(studioBase + '/api/actions/product-create', { method: 'POST', body: body })
			.then(function (response) { return response.json(); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false || payload.dryRun !== true) throw new Error(payload.error || result.detail || 'Self-test failed.');
				say('Image upload and cleanup passed. No product was created.', true);
			})
			.catch(function (error) { say(error.message || 'Self-test failed.', false); })
			.finally(function () { selfTest.disabled = false; });
	});

	document.addEventListener('click', function (event) {
		var button = event.target && event.target.closest ? event.target.closest('[data-publish-product]') : null;
		if (!button) return;
		var productSlug = button.getAttribute('data-publish-product');
		if (!productSlug || !window.confirm('Publish ' + productSlug + ' to the live storefront?')) return;
		button.disabled = true;
		var body = new FormData();
		body.set('operation', 'publish');
		body.set('slug', productSlug);
		fetch(studioBase + '/api/actions/product-publish', { method: 'POST', body: body })
			.then(function (response) { return response.json(); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false) throw new Error(payload.error || result.detail || 'Publish failed.');
				window.location.reload();
			})
			.catch(function (error) { say(error.message || 'Publish failed.', false); button.disabled = false; });
	});

	createVariant(0);
})();
