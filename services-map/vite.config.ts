import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/',
  server: {
    proxy: {
      '^/health/tags$': {
        target: 'https://tags.jamming-bot.arthew0.online',
        changeOrigin: true,
        rewrite: () => '/healthz',
      },
      '^/health/semantic$': {
        target: 'https://semantic.jamming-bot.arthew0.online',
        changeOrigin: true,
        rewrite: () => '/health',
      },
    },
  },
})
