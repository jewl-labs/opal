import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const rootDir = path.dirname(fileURLToPath(import.meta.url))
const nodeModules = (pkg: string) => path.resolve(rootDir, 'node_modules', pkg)

export default defineConfig({
	plugins: [react()],
	test: {
		environment: 'node',
		environmentOptions: {
			happyDOM: {
				url: 'http://localhost:3000',
			},
		},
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
})
