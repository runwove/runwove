import { resolve } from 'node:path'
import { packWorkflow } from '@runwove/runtime-local'
import vue from '@vitejs/plugin-vue'
import { presetWind3 } from 'unocss'
import UnoCSS from 'unocss/vite'
import { defineConfig } from 'vite'

const outDir = resolve(import.meta.dirname, '../../packages/cli/web')

export default defineConfig({
  publicDir: false,
  plugins: [
    vue(),
    UnoCSS({
      presets: [
        presetWind3(),
      ],
    }),
    {
      name: 'video-example',
      apply: 'build',
      async writeBundle() {
        await packWorkflow(resolve(import.meta.dirname, '../../examples/video-production'), resolve(outDir, 'example.zip'))
      },
    },
  ],
  build: { outDir, emptyOutDir: true },
})
