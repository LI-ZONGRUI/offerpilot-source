import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  define: { 'import.meta.env.VITE_AI_GATEWAY': JSON.stringify('functions') },
  server: { port: 5173, proxy: { '/api': process.env.JOB_API_PROXY ?? 'http://127.0.0.1:8787' } },
})