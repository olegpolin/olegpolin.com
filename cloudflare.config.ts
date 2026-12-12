import { defineConfig } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'olegpolin',
		compatibilityDate: '2026-12-10',
		observability: { enabled: true }
	}
});
