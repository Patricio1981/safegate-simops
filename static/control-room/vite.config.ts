import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Forge Custom UI serves assets from a same-origin CDN inside a sandboxed iframe.
 * Vite's default `crossorigin` attribute on <script type="module"> and <link>
 * can trigger CORS blocks on some Forge CDN/iframe setups, leaving a blank frame.
 */
function stripCrossorigin(): Plugin {
  return {
    name: 'strip-crossorigin',
    transformIndexHtml(html: string) {
      return html.replace(/ crossorigin/g, '');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), stripCrossorigin()],
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
  },
});
