(function () {
	'use strict';

	var PIXEL_ID = String(window.JV_META_PIXEL_ID || '');
	var IS_LOCAL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
	var DELIVERY_OUTBOX_KEY = 'jv_meta_delivery_outbox_v1';
	var queuedCalls = (window.jvTrack && window.jvTrack.queue) || [];
	var pixelReady = false;
	var pixelScheduled = false;
	var browserQueue = [];

	function readDeliveryOutbox() {
		try {
			var parsed = JSON.parse(localStorage.getItem(DELIVERY_OUTBOX_KEY) || '[]');
			if (!Array.isArray(parsed)) return [];
			var cutoff = Date.now() - 86400000;
			return parsed.filter(function (entry) {
				return entry && entry.queuedAt > cutoff && entry.payload && entry.payload.event_id;
			}).slice(-30);
		} catch (e) {
			return [];
		}
	}

	function writeDeliveryOutbox(entries) {
		try { localStorage.setItem(DELIVERY_OUTBOX_KEY, JSON.stringify(entries.slice(-30))); } catch (e) {}
	}

	function rememberDelivery(payload) {
		// Never persist checkout contact fields in browser storage. Those events
		// still receive fetch + sendBeacon redundancy; the durable server outbox
		// takes over as soon as either first-party request arrives.
		if (payload.user_data && Object.keys(payload.user_data).length) return false;
		var entries = readDeliveryOutbox();
		if (!entries.some(function (entry) { return entry.payload.event_id === payload.event_id; })) {
			entries.push({ queuedAt: Date.now(), payload: payload });
			writeDeliveryOutbox(entries);
		}
		return true;
	}

	function forgetDelivery(eventId) {
		writeDeliveryOutbox(readDeliveryOutbox().filter(function (entry) {
			return entry.payload.event_id !== eventId;
		}));
	}

	function beaconDelivery(payload) {
		try {
			return !!(navigator.sendBeacon && navigator.sendBeacon(
				'/api/meta/events',
				new Blob([JSON.stringify(payload)], { type: 'application/json' })
			));
		} catch (e) {
			return false;
		}
	}

	function postDelivery(payload, persisted) {
		try {
			fetch('/api/meta/events', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload),
				keepalive: true,
			})
				.then(function (response) {
					if (!response.ok) throw new Error('Tracking endpoint rejected the event.');
					if (persisted) forgetDelivery(payload.event_id);
				})
				.catch(function () { beaconDelivery(payload); });
		} catch (e) {
			beaconDelivery(payload);
		}
	}

	function flushDeliveryOutbox() {
		readDeliveryOutbox().slice(0, 10).forEach(function (entry) {
			postDelivery(entry.payload, true);
		});
	}

	function cookie(name) {
		var prefix = name + '=';
		var parts = document.cookie.split(';');
		for (var i = 0; i < parts.length; i++) {
			var part = parts[i].trim();
			if (part.indexOf(prefix) === 0) return decodeURIComponent(part.slice(prefix.length));
		}
		return '';
	}

	function setCookie(name, value) {
		document.cookie = name + '=' + encodeURIComponent(value) + '; Max-Age=7776000; Path=/; SameSite=Lax; Secure';
	}

	function randomDigits() {
		if (window.crypto && window.crypto.getRandomValues) {
			var values = new Uint32Array(2);
			window.crypto.getRandomValues(values);
			return String(values[0]) + String(values[1]);
		}
		return String(Math.floor(Math.random() * 1e16));
	}

	function getBrowserId() {
		try {
			var id = localStorage.getItem('jv_bid');
			if (!id) {
				id = 'b-' + Date.now().toString(36) + '-' + randomDigits().slice(0, 12);
				localStorage.setItem('jv_bid', id);
			}
			return id;
		} catch (e) {
			return '';
		}
	}

	function firstTouchFbclid() {
		var direct = new URLSearchParams(window.location.search).get('fbclid');
		if (direct) return direct;
		try {
			var stored = JSON.parse(localStorage.getItem('jv_utm') || '{}');
			return stored && stored.fbclid ? String(stored.fbclid) : '';
		} catch (e) {
			return '';
		}
	}

	function ensureMetaCookies() {
		var now = Date.now();
		var fbp = cookie('_fbp');
		if (!fbp) {
			fbp = 'fb.1.' + now + '.' + randomDigits();
			setCookie('_fbp', fbp);
		}
		var fbc = cookie('_fbc');
		var fbclid = firstTouchFbclid();
		if (!fbc && fbclid && /^[A-Za-z0-9._-]{1,300}$/.test(fbclid)) {
			fbc = 'fb.1.' + now + '.' + fbclid;
			setCookie('_fbc', fbc);
		}
		return { fbp: fbp, fbc: fbc };
	}

	function newEventId(eventName) {
		var suffix = window.crypto && window.crypto.randomUUID
			? window.crypto.randomUUID()
			: Date.now().toString(36) + '-' + randomDigits();
		// Namespace IDs so this direct integration can never deduplicate against
		// Shopify's own browser/server event IDs on the shared Meta dataset.
		return 'jalveda:' + String(eventName || 'event').toLowerCase() + ':' + suffix;
	}

	function initPixel() {
		if (pixelReady || !PIXEL_ID) return;
		ensureMetaCookies();
		if (IS_LOCAL) {
			pixelReady = true;
			return;
		}
		(function (f, b, e, v, n, t, s) {
			if (f.fbq) return;
			n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
			if (!f._fbq) f._fbq = n;
			n.push = n;
			n.loaded = true;
			n.version = '2.0';
			n.queue = [];
			t = b.createElement(e);
			t.async = true;
			t.src = v;
			s = b.getElementsByTagName(e)[0];
			s.parentNode.insertBefore(t, s);
		})(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
		// JalVed reports every supported standard event explicitly. Disable
		// Meta's inferred/automatic event configuration so a thank-you page or
		// checkout button can never be guessed as an extra Purchase.
		window.fbq('set', 'autoConfig', false, PIXEL_ID);
		window.fbq('init', PIXEL_ID);
		pixelReady = true;
		browserQueue.splice(0).forEach(function (call) {
			window.fbq('trackSingle', PIXEL_ID, call.eventName, call.customData, { eventID: call.eventId });
		});
	}

	function schedulePixel() {
		if (IS_LOCAL || pixelScheduled || !PIXEL_ID) return;
		pixelScheduled = true;
		var startWhenIdle = function () {
			if (window.requestIdleCallback) window.requestIdleCallback(initPixel, { timeout: 1000 });
			else setTimeout(initPixel, 100);
		};
		if (document.readyState === 'complete') startWhenIdle();
		else window.addEventListener('load', startWhenIdle, { once: true });
		// First-party CAPI has already received the event. This upper bound keeps
		// the browser copy near-real-time without letting Meta's third-party JS
		// compete with the product image and checkout controls on slow devices.
		setTimeout(initPixel, 3000);
	}

	function sendBrowser(call) {
		if (IS_LOCAL || !PIXEL_ID) return;
		if (pixelReady && window.fbq) {
			window.fbq('trackSingle', PIXEL_ID, call.eventName, call.customData, { eventID: call.eventId });
			return;
		}
		browserQueue.push(call);
		schedulePixel();
	}

	function sendServer(eventName, eventId, customData, options) {
		if (options && options.server === false) return;
		var ids = ensureMetaCookies();
		var payload = {
			consent: true,
			event_name: eventName,
			event_id: eventId,
			event_time: Math.floor(Date.now() / 1000),
			event_source_url: window.location.href,
			custom_data: customData || {},
			user_data: (options && options.userData) || {},
			browser_id: getBrowserId(),
			fbp: ids.fbp,
			fbc: ids.fbc,
		};
		var persisted = rememberDelivery(payload);
		postDelivery(payload, persisted);
	}

	function dispatch(call) {
		sendBrowser(call);
		sendServer(call.eventName, call.eventId, call.customData, call.options);
		if (IS_LOCAL) {
			window.__JV_META_DEBUG_EVENTS = window.__JV_META_DEBUG_EVENTS || [];
			window.__JV_META_DEBUG_EVENTS.push({
				eventName: call.eventName,
				eventId: call.eventId,
				customData: JSON.parse(JSON.stringify(call.customData || {})),
				server: !(call.options && call.options.server === false),
			});
			console.debug('[Meta]', call.eventName, call.eventId, JSON.stringify(call.customData));
		}
	}

	function track(eventName, customData, options) {
		// Purchase is deliberately server-only. The order service writes one
		// durable, order-number-keyed CAPI event after the order exists. Blocking
		// browser Purchase here prevents a missed Pixel/CAPI deduplication from
		// inflating revenue or training campaigns on conversions that did not
		// happen, while all upper-funnel events remain browser + server.
		if (String(eventName || '') === 'Purchase') return '';
		options = options || {};
		var call = {
			eventName: String(eventName || ''),
			customData: Object.assign(
				{ event_source: 'jalveda_storefront' },
				customData && typeof customData === 'object' ? customData : {}
			),
			options: options,
			eventId: String(options.eventId || newEventId(eventName)),
		};
		dispatch(call);
		return call.eventId;
	}

	function context() {
		var ids = ensureMetaCookies();
		return {
			consent: true,
			fbp: ids.fbp,
			fbc: ids.fbc,
			eventSourceUrl: window.location.href,
		};
	}

	window.jvTrack = track;
	window.jvMetaContext = context;

	// Retry only events left behind by an earlier page/network failure before
	// adding this page's fresh events to the outbox.
	flushDeliveryOutbox();
	// PageView is deliberately first, even when product scripts queued events
	// before this deferred file finished loading.
	track('PageView', {});
	queuedCalls.forEach(function (args) { track.apply(null, Array.prototype.slice.call(args)); });
	window.addEventListener('online', flushDeliveryOutbox);
	window.addEventListener('pagehide', function () {
		readDeliveryOutbox().slice(0, 10).forEach(function (entry) {
			beaconDelivery(entry.payload);
		});
	});
})();
