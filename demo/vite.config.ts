import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const nodeModules = (pkg: string) => path.resolve(rootDir, 'node_modules', pkg)

export default defineConfig(({ mode }) => {
	const nodeEnv = JSON.stringify(mode === 'production' ? 'production' : 'development')
	return {
		plugins: [react(), cloudflare()],
		define: {
			'process.env.NODE_ENV': nodeEnv,
			'process.env["NODE_ENV"]': nodeEnv,
		},
		resolve: {
			alias: [
				{ find: /^@solana\/kit$/, replacement: nodeModules('@solana/kit') },
				{ find: /^@solana\/program-client-core$/, replacement: nodeModules('@solana/program-client-core') },
				{ find: /^@solana\/addresses$/, replacement: nodeModules('@solana/addresses') },
				{ find: /^@solana\/codecs$/, replacement: nodeModules('@solana/codecs') },
				{ find: /^@solana\/sysvars$/, replacement: nodeModules('@solana/sysvars') },
				{ find: /^@solana-program\/token$/, replacement: nodeModules('@solana-program/token') },
				{ find: /^@noble\/hashes\/(.*)$/, replacement: `${nodeModules('@noble/hashes')}/$1` },
				{ find: /^@noble\/hashes$/, replacement: nodeModules('@noble/hashes') },
				{ find: /^zod$/, replacement: nodeModules('zod') },
			],
		},
		server: {
			fs: {
				allow: [rootDir, path.resolve(rootDir, '../workflow/answer-question')],
			},
		},
	}
})
