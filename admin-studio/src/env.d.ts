/// <reference types="astro/client" />

declare namespace App {
	interface Locals {
		studioSession?: {
			subject: string;
			role: 'owner' | 'analyst' | 'support' | 'viewer';
			expiresAt: number;
		};
	}
}
