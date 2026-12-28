import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: './wrangler.toml' },
        // .dev.vars is loaded into tests too. Sign-in must stay off unless a
        // test turns it on, whatever is in that file.
        miniflare: {
          bindings: {
            GOOGLE_CLIENT_ID: '',
            GOOGLE_CLIENT_SECRET: '',
            OWNER_EMAIL: '',
            ALLOWED_EMAILS: '',
            TOKEN_ENC_KEY: '',
          },
        },
      },
    },
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/env.d.ts'],
    },
  },
});
