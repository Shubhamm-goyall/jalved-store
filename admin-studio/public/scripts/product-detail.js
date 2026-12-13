(function () {
	'use strict';
	var studioBase = document.documentElement.getAttribute('data-studio-base') || '';
	var form = document.querySelector('[data-product-image-form]');
	if (!form) return;

	var input = form.querySelector('[data-product-image-input]');
	var list = form.querySelector('[data-product-image-list]');
	var add = form.querySelector('[data-product-image-add]');
	var submit = form.querySelector('[data-product-image-submit]');
	var output = form.querySelector('[data-product-image-output]');
	var summary = form.querySelector('[data-product-image-summary]');
	var previewUrls = [];
	var galleryDirty = false;

	function say(message, ok) {
		output.textContent = message;
		output.style.color = ok ? 'var(--forest)' : 'var(--red)';
	}

	function clearPreviews() {
		previewUrls.forEach(URL.revokeObjectURL);
		previewUrls = [];
	}

	function cards() { return Array.from(list.querySelectorAll('[data-gallery-item]')); }
	function refresh() {
		var rows = cards();
		rows.forEach(function (card, index) {
			card.querySelector('[data-gallery-position]').textContent = String(index + 1);
			card.querySelector('[data-gallery-left]').disabled = index === 0;
			card.querySelector('[data-gallery-right]').disabled = index === rows.length - 1;
		});
		var firstImage = rows[0] && rows[0].querySelector('img');
		var hero = document.querySelector('[data-preview-image]');
		if (firstImage && hero) hero.src = firstImage.src;
		summary.textContent = rows.length + ' image' + (rows.length === 1 ? '' : 's') + ' · first image is the storefront hero · uploads become lightweight WebP';
	}
	function changed() {
		galleryDirty = true;
		submit.disabled = false;
		refresh();
	}
	function cardForFile(file) {
		var url = URL.createObjectURL(file);
		previewUrls.push(url);
		var card = document.createElement('article');
		card.className = 'editor-gallery-card is-new';
		card.setAttribute('data-gallery-item', '');
		card._galleryFile = file;
		card._galleryUrl = url;
		card.innerHTML = '<div class="editor-gallery-image"><img alt=""><span data-gallery-position></span></div>' +
			'<div class="editor-gallery-buttons"><button type="button" data-gallery-left aria-label="Move image left">←</button><button type="button" data-gallery-right aria-label="Move image right">→</button><button type="button" data-gallery-remove aria-label="Remove image">Remove</button></div>';
		card.querySelector('img').src = url;
		card.querySelector('img').alt = file.name || 'New product image';
		return card;
	}

	add.addEventListener('click', function () { input.click(); });
	input.addEventListener('change', function () {
		var files = Array.from(input.files || []);
		var remaining = 8 - cards().length;
		if (remaining <= 0) { say('A gallery can have at most 8 images.', false); input.value = ''; return; }
		if (files.some(function (file) { return file.size > 20 * 1024 * 1024; })) { say('Each source image must be 20 MB or smaller.', false); input.value = ''; return; }
		files.slice(0, remaining).forEach(function (file) { list.appendChild(cardForFile(file)); });
		if (files.length > remaining) say('Only the first ' + remaining + ' selected images were added.', false);
		else say('New images added. Arrange them, then save the gallery.', true);
		input.value = '';
		changed();
	});

	list.addEventListener('click', function (event) {
		var card = event.target.closest('[data-gallery-item]');
		if (!card) return;
		if (event.target.closest('[data-gallery-left]') && card.previousElementSibling) { list.insertBefore(card, card.previousElementSibling); changed(); }
		if (event.target.closest('[data-gallery-right]') && card.nextElementSibling) { list.insertBefore(card.nextElementSibling, card); changed(); }
		if (event.target.closest('[data-gallery-remove]')) {
			if (cards().length <= 1) return say('Every product must keep at least one gallery image.', false);
			if (card._galleryUrl) URL.revokeObjectURL(card._galleryUrl);
			card.remove(); changed();
		}
	});

	form.addEventListener('submit', function (event) {
		event.preventDefault();
		if (!galleryDirty) return;
		var rows = cards();
		if (rows.length < 1 || rows.length > 8) return say('Keep between 1 and 8 product images.', false);
		if (!window.confirm('Publish this gallery order to the live product page? Product content, pricing and URL will not change.')) return;
		var body = new FormData();
		body.set('operation', 'update_images');
		body.set('slug', form.querySelector('[name="slug"]').value);
		var order = [];
		var newIndex = 0;
		rows.forEach(function (card) {
			if (card._galleryFile) {
				order.push({ type: 'new', index: newIndex++ });
				body.append('images', card._galleryFile, card._galleryFile.name || ('product-' + newIndex + '.jpg'));
			} else order.push({ type: 'existing', index: Number(card.getAttribute('data-existing-index')) });
		});
		body.set('gallery_order', JSON.stringify(order));

		submit.disabled = true;
		add.disabled = true;
		say('Optimizing and publishing the gallery…', true);
		fetch(studioBase + '/api/actions/product-images', { method: 'POST', body: body })
			.then(function (response) { return response.json().catch(function () { return { ok: false, detail: 'HTTP ' + response.status }; }); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false) throw new Error(payload.error || result.detail || 'Image replacement failed.');
				var saved = Number(payload.originalBytes || 0) - Number(payload.optimizedBytes || 0);
				say('Gallery updated' + (saved > 0 ? ' · removed ' + Math.round(saved / 1024) + ' KB before storage' : '') + '. Refreshing…', true);
				galleryDirty = false;
				window.setTimeout(function () { window.location.reload(); }, 650);
			})
			.catch(function (error) {
				say(error.message || 'Image update failed. The existing gallery was kept.', false);
				submit.disabled = false;
				add.disabled = false;
			});
	});

	window.addEventListener('beforeunload', function (event) { if (galleryDirty) { event.preventDefault(); event.returnValue = ''; } });
	window.addEventListener('pagehide', clearPreviews, { once: true });
	refresh();
})();

(function () {
	'use strict';
	var root = document.querySelector('[data-product-editor]');
	if (!root) return;
	var studioBase = document.documentElement.getAttribute('data-studio-base') || '';
	var bootstrapNode = root.querySelector('[data-product-editor-bootstrap]');
	var bootstrap = {};
	try { bootstrap = JSON.parse(bootstrapNode.textContent || '{}'); } catch (error) {}
	var initial = bootstrap.product || {};
	var initialPage = initial.pageConfig || {};
	var dirty = false;
	var busy = false;
	var descriptionUploading = false;
	var output = root.querySelector('[data-editor-output]');
	var saveState = root.querySelector('[data-editor-save-state]');
	var descriptionCanvas = root.querySelector('[data-description-canvas]');
	var descriptionInput = root.querySelector('[data-description-image-input]');
	var descriptionStatus = root.querySelector('[data-description-upload-status]');
	var removeDescriptionImage = root.querySelector('[data-description-remove-image]');
	var selectedDescriptionImage = null;
	var savedDescriptionRange = null;
	var storefrontOrigin = 'https://jalveda.store';

	function one(selector) { return root.querySelector(selector); }
	function all(selector) { return Array.from(root.querySelectorAll(selector)); }
	function value(selector) { var field = one(selector); return field ? field.value.trim() : ''; }
	function say(message, ok) {
		output.textContent = message || '';
		output.style.color = ok ? 'var(--forest)' : 'var(--red)';
	}
	function setBusy(next) {
		busy = next;
		all('[data-save-draft],[data-publish-editor],[data-discard-draft],[data-rollback-revision]').forEach(function (button) { button.disabled = next; });
	}
	function markDirty() {
		dirty = true;
		saveState.textContent = 'Unsaved private changes';
	}

	all('[data-editor-tab]').forEach(function (button) {
		button.addEventListener('click', function () {
			all('[data-editor-tab]').forEach(function (tab) { tab.setAttribute('aria-selected', tab === button ? 'true' : 'false'); });
			all('[data-editor-pane]').forEach(function (pane) { pane.hidden = pane.getAttribute('data-editor-pane') !== button.getAttribute('data-editor-tab'); });
		});
	});

	function variantRow(data) {
		var row = document.createElement('div');
		row.className = 'editor-variant-row';
		row.setAttribute('data-editor-variant', '');
		row.setAttribute('data-variant-id', String(data.id || Date.now()));
		row.innerHTML = '<div class="field"><label>Variant name</label><input class="input" data-variant-field="title" maxlength="80"></div>' +
			'<div class="field"><label>COD price ₹</label><input class="input" type="number" data-variant-field="price" min="1" step="0.01"></div>' +
			'<div class="field"><label>MRP ₹</label><input class="input" type="number" data-variant-field="mrp" min="1" step="0.01"></div>' +
			'<div class="field"><label>Prepaid saving ₹</label><input class="input" type="number" data-variant-field="prepaidDiscount" min="0" step="0.01"></div>' +
			'<div class="field"><label>Weight (g)</label><input class="input" type="number" data-variant-field="grams" min="0" step="1"></div>' +
			'<div class="field"><label>SKU</label><input class="input" data-variant-field="sku" maxlength="80"></div>' +
			'<label class="product-check"><input type="checkbox" data-variant-field="available" checked> Available</label>' +
			'<button class="variant-remove" type="button" data-remove-editor-variant aria-label="Remove variant">×</button>';
		Object.keys(data).forEach(function (key) {
			var input = row.querySelector('[data-variant-field="' + key + '"]');
			if (!input) return;
			if (input.type === 'checkbox') input.checked = data[key] !== false;
			else input.value = data[key] == null ? '' : String(data[key]);
		});
		return row;
	}

	function collectVariants() {
		return all('[data-editor-variant]').map(function (row) {
			function field(name) { return row.querySelector('[data-variant-field="' + name + '"]'); }
			return {
				id: Number(row.getAttribute('data-variant-id')) || Date.now(),
				title: field('title').value.trim(),
				price: Number(field('price').value),
				mrp: field('mrp').value === '' ? null : Number(field('mrp').value),
				prepaidDiscount: Number(field('prepaidDiscount').value) || 0,
				grams: Number(field('grams').value) || 0,
				sku: field('sku').value.trim(),
				available: field('available').checked
			};
		});
	}

	function collectPage() {
		var page = JSON.parse(JSON.stringify(initialPage));
		all('[data-page-field]').forEach(function (field) { page[field.getAttribute('data-page-field')] = field.value.trim(); });
		all('[data-page-toggle]').forEach(function (field) { page[field.getAttribute('data-page-toggle')] = field.checked; });
		page.deliverySteps = [0, 1, 2].map(function (index) { return { label: value('[data-delivery-label="' + index + '"]'), offsetDays: Number(value('[data-delivery-offset="' + index + '"]')) || 0 }; });
		page.trustBadges = (initialPage.trustBadges || []).slice(0, 5).map(function (badge, index) { return { kind: badge.kind, label: value('[data-trust-label="' + index + '"]'), detail: value('[data-trust-detail="' + index + '"]') }; });
		page.reviews = all('[data-review-row]').map(function (row) { return { name: row.querySelector('[data-review-name]').value.trim(), text: row.querySelector('[data-review-text]').value.trim(), rating: Number(row.querySelector('[data-review-rating]').value) || 5 }; }).filter(function (review) { return review.name || review.text; });
		page.faqs = all('[data-faq-row]').map(function (row) { return { question: row.querySelector('[data-faq-question]').value.trim(), answer: row.querySelector('[data-faq-answer]').value.trim() }; }).filter(function (faq) { return faq.question || faq.answer; });
		return page;
	}

	function collect() {
		return {
			slug: initial.slug,
			title: value('[data-editor-field="title"]'),
			vendor: value('[data-editor-field="vendor"]'),
			tags: value('[data-editor-field="tags"]').split(',').map(function (tag) { return tag.trim(); }).filter(Boolean),
			descriptionHtml: descriptionHtmlForStorage(),
			variants: collectVariants(),
			pageConfig: collectPage()
		};
	}

	function descriptionDisplayUrl(source) {
		return source && source.charAt(0) === '/' && source.charAt(1) !== '/' ? storefrontOrigin + source : source;
	}

	function hydrateDescriptionImages(container) {
		Array.from((container || descriptionCanvas).querySelectorAll('img')).forEach(function (image) {
			var source = image.getAttribute('data-storefront-src') || image.getAttribute('src') || '';
			if (source.indexOf(storefrontOrigin + '/') === 0) source = source.slice(storefrontOrigin.length);
			if (source.charAt(0) === '/' && source.charAt(1) !== '/') {
				image.setAttribute('data-storefront-src', source);
				image.src = descriptionDisplayUrl(source);
			}
		});
	}

	function descriptionHtmlForStorage() {
		// Never assign a relative value to a real <img> element's src: even on a
		// detached clone, the browser fetches it immediately against this origin,
		// which the auth middleware redirects to /login (see safeDescriptionPreview
		// above for the same eager-fetch hazard). Rewrite the origin back out of the
		// serialized HTML string instead, after the clone keeps its live absolute src.
		var clone = descriptionCanvas.cloneNode(true);
		clone.querySelectorAll('.description-upload-placeholder').forEach(function (node) { node.remove(); });
		clone.querySelectorAll('img').forEach(function (image) {
			image.removeAttribute('data-storefront-src');
			image.classList.remove('is-selected');
			if (!image.getAttribute('class')) image.removeAttribute('class');
		});
		var escapedOrigin = storefrontOrigin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		var absoluteSrc = new RegExp('(<img\\b[^>]*?\\bsrc=)(["\'])' + escapedOrigin + '\\/', 'gi');
		return clone.innerHTML.replace(absoluteSrc, function (_match, prefix, quote) { return prefix + quote + '/'; });
	}

	function rangeInsideDescription() {
		var selection = window.getSelection();
		if (selection && selection.rangeCount) {
			var range = selection.getRangeAt(0);
			if (descriptionCanvas.contains(range.commonAncestorContainer)) return range.cloneRange();
		}
		var end = document.createRange();
		end.selectNodeContents(descriptionCanvas);
		end.collapse(false);
		return end;
	}

	function rememberDescriptionRange() { savedDescriptionRange = rangeInsideDescription(); }
	function insertAtDescriptionRange(node, range) {
		var target = range || savedDescriptionRange || rangeInsideDescription();
		target.deleteContents();
		target.insertNode(node);
		target.setStartAfter(node);
		target.collapse(true);
		savedDescriptionRange = target.cloneRange();
		var selection = window.getSelection();
		if (selection) { selection.removeAllRanges(); selection.addRange(target); }
	}

	function descriptionUpload(files) {
		files = Array.from(files || []).filter(function (file) { return file && (file.type || '').toLowerCase().indexOf('image/') === 0 || /\.(?:jpe?g|png|webp|avif|gif|heic|heif|bmp|tiff?|svg)$/i.test(file && file.name || ''); });
		if (!files.length) return;
		if (files.length > 8) { descriptionStatus.textContent = 'Add no more than 8 images at once.'; return; }
		if (files.some(function (file) { return file.size > 20 * 1024 * 1024; })) { descriptionStatus.textContent = 'Each source image must be 20 MB or smaller.'; return; }
		if (descriptionUploading) { descriptionStatus.textContent = 'Please wait for the current image upload.'; return; }
		var placeholders = files.map(function (_, index) {
			var holder = document.createElement('div');
			holder.className = 'description-upload-placeholder';
			holder.setAttribute('contenteditable', 'false');
			holder.textContent = 'Optimizing image ' + (index + 1) + '…';
			insertAtDescriptionRange(holder, savedDescriptionRange);
			return holder;
		});
		var body = new FormData();
		body.set('slug', initial.slug);
		files.forEach(function (file, index) { body.append('images', file, file.name || ('description-' + (index + 1) + '.jpg')); });
		descriptionUploading = true;
		descriptionStatus.textContent = 'Uploading and compressing ' + files.length + ' image' + (files.length === 1 ? '' : 's') + '…';
		fetch(studioBase + '/api/actions/product-content-images', { method: 'POST', body: body })
			.then(function (response) { return response.json().catch(function () { return { ok: false, detail: 'HTTP ' + response.status }; }); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false || !Array.isArray(payload.assets)) throw new Error(payload.error || result.detail || 'Image upload failed.');
				payload.assets.forEach(function (asset, index) {
					var image = document.createElement('img');
					image.setAttribute('data-storefront-src', asset.url);
					image.src = descriptionDisplayUrl(asset.url);
					image.alt = '';
					image.loading = 'lazy';
					image.decoding = 'async';
					if (asset.width) image.width = Number(asset.width);
					if (asset.height) image.height = Number(asset.height);
					placeholders[index].replaceWith(image);
				});
				var original = payload.assets.reduce(function (sum, asset) { return sum + Number(asset.originalBytes || 0); }, 0);
				var optimized = payload.assets.reduce(function (sum, asset) { return sum + Number(asset.storedBytes || 0); }, 0);
				var savedKb = Math.max(0, Math.round((original - optimized) / 1024));
				descriptionStatus.textContent = 'Images ready' + (savedKb ? ' · ' + savedKb + ' KB removed' : '') + '.';
				markDirty(); updatePreview();
			})
			.catch(function (error) {
				placeholders.forEach(function (holder) { holder.remove(); });
				descriptionStatus.textContent = error.message || 'Image upload failed.';
			})
			.finally(function () { descriptionUploading = false; descriptionInput.value = ''; });
	}

	function fileFromDataUrl(url, index) {
		return fetch(url).then(function (response) { return response.blob(); }).then(function (blob) {
			return new File([blob], 'pasted-image-' + (index + 1) + '.' + ((blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg')), { type: blob.type || 'image/png' });
		});
	}

	function validate(product) {
		if (descriptionUploading) throw new Error('Wait for the description images to finish uploading.');
		if (product.title.length < 3) throw new Error('Product title must be at least 3 characters.');
		if (!product.variants.length || product.variants.length > 12) throw new Error('Add between 1 and 12 variants.');
		product.variants.forEach(function (variant, index) {
			if (!variant.title) throw new Error('Variant ' + (index + 1) + ' needs a name.');
			if (!Number.isFinite(variant.price) || variant.price <= 0) throw new Error('Variant ' + (index + 1) + ' needs a valid price.');
			if (variant.mrp != null && variant.mrp < variant.price) throw new Error('Variant ' + (index + 1) + ' MRP cannot be below its COD price.');
			if (variant.prepaidDiscount > variant.price) throw new Error('Variant ' + (index + 1) + ' prepaid saving cannot exceed its price.');
		});
		if (!product.variants.some(function (variant) { return variant.available; })) throw new Error('Keep at least one variant available.');
		product.pageConfig.faqs.forEach(function (faq, index) { if (!faq.question || !faq.answer) throw new Error('FAQ ' + (index + 1) + ' needs both a question and answer.'); });
		product.pageConfig.reviews.forEach(function (review, index) { if (!review.name || !review.text) throw new Error('Review ' + (index + 1) + ' needs both a name and review.'); });
	}

	function api(operation, extra) {
		var body = new FormData();
		body.set('operation', operation);
		body.set('slug', initial.slug);
		Object.keys(extra || {}).forEach(function (key) { body.set(key, String(extra[key])); });
		return fetch(studioBase + '/api/actions/product-editor', { method: 'POST', body: body })
			.then(function (response) { return response.json().catch(function () { return { ok: false, detail: 'HTTP ' + response.status }; }); })
			.then(function (result) {
				var payload = {};
				try { payload = JSON.parse(result.detail || '{}'); } catch (error) {}
				if (!result.ok || payload.ok === false) throw new Error(payload.error || result.detail || 'Product editor request failed.');
				return payload;
			});
	}

	function saveDraft(silent) {
		var product = collect();
		validate(product);
		if (!silent) { setBusy(true); say('Saving a private draft…', true); }
		return api('save_draft', { payload: JSON.stringify(product) }).then(function () {
			dirty = false;
			saveState.textContent = 'Private draft saved just now';
			if (!silent) say('Draft saved. Customers still see the current live page.', true);
			return product;
		}).finally(function () { if (!silent) setBusy(false); });
	}

	function rewriteRelativeImageSrcs(html) {
		return (html || '').replace(/(<img\b[^>]*?\bsrc=)(["'])\/(?!\/)/gi, function (_match, prefix, quote) { return prefix + quote + storefrontOrigin + '/'; });
	}

	function safeDescriptionPreview(html) {
		// Rewrite relative "/desc/..." src attributes to the storefront origin before parsing:
		// DOMParser fetches <img src> eagerly during parsing, so a same-origin relative path
		// would hit the Admin Studio itself (and get redirected to /login) before line below runs.
		var parsed = new DOMParser().parseFromString('<div>' + rewriteRelativeImageSrcs(html) + '</div>', 'text/html');
		parsed.querySelectorAll('script,style,iframe,object,embed,form,input,button,textarea,select').forEach(function (node) { node.remove(); });
		parsed.querySelectorAll('*').forEach(function (node) {
			Array.from(node.attributes).forEach(function (attribute) { if (!['src', 'alt', 'href'].includes(attribute.name.toLowerCase())) node.removeAttribute(attribute.name); });
			if (node.hasAttribute('href') && !/^(?:https:\/\/|\/|mailto:)/i.test(node.getAttribute('href'))) node.removeAttribute('href');
			if (node.hasAttribute('src') && !/^(?:https:\/\/|\/)/i.test(node.getAttribute('src'))) node.removeAttribute('src');
		});
		parsed.querySelectorAll('img[src]').forEach(function (image) { image.src = descriptionDisplayUrl(image.getAttribute('src')); });
		return parsed.body.firstElementChild.innerHTML;
	}

	function updatePreview() {
		var product = collect();
		var first = product.variants[0] || {};
		one('[data-preview-title]').textContent = product.title || 'Product title';
		one('[data-preview-subtitle]').textContent = product.pageConfig.subtitle || '';
		one('[data-preview-promo]').textContent = product.pageConfig.promoBadge || '';
		one('[data-preview-price]').textContent = '₹' + (Number(first.price || 0)).toLocaleString('en-IN');
		var mrp = one('[data-preview-mrp]');
		if (mrp) { mrp.textContent = first.mrp ? '₹' + Number(first.mrp).toLocaleString('en-IN') : ''; mrp.hidden = !first.mrp; }
		one('[data-preview-cod]').textContent = product.pageConfig.codButtonLabel || 'Order Now';
		one('[data-preview-prepaid]').textContent = (product.pageConfig.prepaidButtonLabel || 'Pay Online').replace('{saving}', String(first.prepaidDiscount || 0));
		one('[data-preview-description]').innerHTML = product.pageConfig.showDescription ? safeDescriptionPreview(product.descriptionHtml) : '<em>Description hidden</em>';
		var variants = one('[data-preview-variants]');
		variants.textContent = '';
		product.variants.forEach(function (variant, index) { var chip = document.createElement('span'); chip.textContent = variant.title; if (index === 0) chip.className = 'selected'; variants.appendChild(chip); });
		var seoTitle = one('[data-preview-seo-title]'); if (seoTitle) seoTitle.textContent = product.pageConfig.seoTitle || product.title;
		var seoDescription = one('[data-preview-seo-description]'); if (seoDescription) seoDescription.textContent = product.pageConfig.seoDescription || 'Search engines will use the product-page fallback description.';
		var seoTitleCount = one('[data-seo-title-count]'); if (seoTitleCount) seoTitleCount.textContent = String((product.pageConfig.seoTitle || '').length);
		var seoDescriptionCount = one('[data-seo-description-count]'); if (seoDescriptionCount) seoDescriptionCount.textContent = String((product.pageConfig.seoDescription || '').length);
	}

	one('[data-add-editor-variant]').addEventListener('click', function () {
		var rows = all('[data-editor-variant]');
		if (rows.length >= 12) return say('A product can have at most 12 variants.', false);
		one('[data-editor-variants]').appendChild(variantRow({ id: Date.now() * 100 + rows.length, title: 'New variant', price: rows[0] ? Number(rows[0].querySelector('[data-variant-field="price"]').value) : 1, mrp: '', prepaidDiscount: 100, grams: 0, sku: '', available: true }));
		markDirty(); updatePreview();
	});

	root.addEventListener('click', function (event) {
		var removeVariant = event.target.closest('[data-remove-editor-variant]');
		if (removeVariant) {
			if (all('[data-editor-variant]').length <= 1) return say('Every product needs at least one variant.', false);
			removeVariant.closest('[data-editor-variant]').remove(); markDirty(); updatePreview();
		}
		var removeRow = event.target.closest('[data-remove-list-row]');
		if (removeRow) { removeRow.closest('[data-review-row],[data-faq-row]').remove(); markDirty(); updatePreview(); }
		var command = event.target.closest('[data-editor-command]');
		if (command) {
			descriptionCanvas.focus();
			var name = command.getAttribute('data-editor-command');
			var commandValue = command.getAttribute('data-editor-command-value') || null;
			document.execCommand(name, false, commandValue);
			markDirty(); updatePreview();
		}
		if (event.target.closest('[data-description-add-images]')) { rememberDescriptionRange(); descriptionInput.click(); }
		if (event.target.closest('[data-description-remove-image]') && selectedDescriptionImage) {
			selectedDescriptionImage.remove();
			selectedDescriptionImage = null;
			removeDescriptionImage.hidden = true;
			markDirty(); updatePreview();
		}
	});

	all('.rich-toolbar button').forEach(function (button) { button.addEventListener('mousedown', function (event) { event.preventDefault(); }); });
	descriptionInput.addEventListener('change', function () { descriptionUpload(descriptionInput.files); });
	descriptionCanvas.addEventListener('keyup', rememberDescriptionRange);
	descriptionCanvas.addEventListener('mouseup', rememberDescriptionRange);
	descriptionCanvas.addEventListener('click', function (event) {
		if (selectedDescriptionImage) selectedDescriptionImage.classList.remove('is-selected');
		selectedDescriptionImage = event.target.closest('img');
		if (selectedDescriptionImage) selectedDescriptionImage.classList.add('is-selected');
		removeDescriptionImage.hidden = !selectedDescriptionImage;
	});
	descriptionCanvas.addEventListener('paste', function (event) {
		rememberDescriptionRange();
		var clipboard = event.clipboardData;
		if (!clipboard) return;
		var pastedFiles = Array.from(clipboard.items || []).filter(function (item) { return item.kind === 'file' && item.type.indexOf('image/') === 0; }).map(function (item) { return item.getAsFile(); }).filter(Boolean);
		if (pastedFiles.length) { event.preventDefault(); descriptionUpload(pastedFiles); return; }
		var html = clipboard.getData('text/html') || '';
		var dataUrls = Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('img[src^="data:image/"]')).map(function (image) { return image.src; });
		if (dataUrls.length) {
			event.preventDefault();
			Promise.all(dataUrls.slice(0, 8).map(fileFromDataUrl)).then(descriptionUpload).catch(function () { descriptionStatus.textContent = 'That pasted image could not be read. Use Add images instead.'; });
		}
	});
	descriptionCanvas.addEventListener('dragover', function (event) { if (Array.from(event.dataTransfer && event.dataTransfer.items || []).some(function (item) { return item.kind === 'file'; })) event.preventDefault(); });
	descriptionCanvas.addEventListener('drop', function (event) {
		var dropped = Array.from(event.dataTransfer && event.dataTransfer.files || []).filter(function (file) { return file.type.indexOf('image/') === 0; });
		if (dropped.length) { event.preventDefault(); rememberDescriptionRange(); descriptionUpload(dropped); }
	});

	function addReview() {
		if (all('[data-review-row]').length >= 20) return say('A product can have at most 20 custom reviews.', false);
		var row = document.createElement('div'); row.className = 'editor-list-row'; row.setAttribute('data-review-row', '');
		row.innerHTML = '<div class="field"><label>Name</label><input class="input" data-review-name></div><div class="field editor-list-text"><label>Review</label><textarea class="input editor-short-text" data-review-text></textarea></div><div class="field"><label>Stars</label><select class="input" data-review-rating><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></div><button class="variant-remove" type="button" data-remove-list-row>×</button>';
		one('[data-review-list]').appendChild(row); markDirty();
	}
	function addFaq() {
		if (all('[data-faq-row]').length >= 12) return say('A product can have at most 12 FAQs.', false);
		var row = document.createElement('div'); row.className = 'editor-list-row'; row.setAttribute('data-faq-row', '');
		row.innerHTML = '<div class="field"><label>Question</label><input class="input" data-faq-question></div><div class="field editor-list-text"><label>Answer</label><textarea class="input editor-short-text" data-faq-answer></textarea></div><button class="variant-remove" type="button" data-remove-list-row>×</button>';
		one('[data-faq-list]').appendChild(row); markDirty();
	}
	one('[data-add-review]').addEventListener('click', addReview);
	one('[data-add-faq]').addEventListener('click', addFaq);

	root.addEventListener('input', function (event) { if (event.target.matches('input,textarea,select,[contenteditable="true"]')) { markDirty(); updatePreview(); } });
	root.addEventListener('change', function (event) { if (event.target.matches('input,textarea,select')) { markDirty(); updatePreview(); } });
	one('[data-save-draft]').addEventListener('click', function () { saveDraft(false).catch(function (error) { setBusy(false); say(error.message, false); }); });
	one('[data-publish-editor]').addEventListener('click', function () {
		if (busy || !window.confirm('Publish these changes to the live product page now? The current live version will be kept in History.')) return;
		setBusy(true); say('Validating and saving the private draft…', true);
		saveDraft(true).then(function () { say('Publishing atomically…', true); return api('publish_draft'); })
			.then(function () { dirty = false; say('Published. Refreshing the editor…', true); window.setTimeout(function () { window.location.reload(); }, 700); })
			.catch(function (error) { setBusy(false); say(error.message, false); });
	});
	var discard = one('[data-discard-draft]');
	if (discard) discard.addEventListener('click', function () {
		if (!window.confirm('Discard the private draft and reload the live version?')) return;
		setBusy(true); api('discard_draft').then(function () { dirty = false; window.location.reload(); }).catch(function (error) { setBusy(false); say(error.message, false); });
	});
	all('[data-rollback-revision]').forEach(function (button) {
		button.addEventListener('click', function () {
			if (!window.confirm('Restore this previous content and pricing version to the live page? Current images and URL stay unchanged.')) return;
			setBusy(true); say('Restoring the selected revision…', true);
			api('rollback_revision', { revision_id: button.getAttribute('data-rollback-revision') }).then(function () { dirty = false; window.location.reload(); }).catch(function (error) { setBusy(false); say(error.message, false); });
		});
	});
	window.addEventListener('beforeunload', function (event) { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
	hydrateDescriptionImages(descriptionCanvas);
	updatePreview();
})();
