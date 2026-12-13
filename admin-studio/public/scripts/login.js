document.getElementById('reveal')?.addEventListener('click', () => {
	const input = document.getElementById('password');
	const button = document.getElementById('reveal');
	if (!(input instanceof HTMLInputElement)) return;
	input.type = input.type === 'password' ? 'text' : 'password';
	button?.setAttribute('aria-label', input.type === 'password' ? 'Show password' : 'Hide password');
});
