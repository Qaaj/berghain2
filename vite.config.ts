import { defineConfig } from 'vite';
import { graphEditorPlugin } from './tools/graph/vite-plugin';

// Dev serves two pages: the game (index.html) and the content graph editor (editor.html, at /editor). The build only
// takes index.html (Vite's default input), so the editor and React never ship with the game.
export default defineConfig({
  plugins: [graphEditorPlugin()],
  server: {
    watch: { ignored: ['**/.graph-cache/**', '**/OG/**'] },
  },
});
