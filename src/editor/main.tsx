import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/base.css';
import './editor.css';
import { App } from './App';
import * as store from './store';
import { registerNodeTypes } from '../graph/nodes';
import { boot, externalChange, subscribe } from './store';
import { followEditor, pipelineState } from './pipeline';

// The content graph editor (docs/content-graphs.md). Dev only: served by the game's Vite dev server at /editor and
// never part of `vite build`.

// Pipeline node types live in src/graph/pipeline-nodes.ts once the asset pipeline lands; the glob is empty until then,
// and registering happens as a side effect of importing it.
import.meta.glob('../graph/pipeline-nodes.ts', { eager: true });

if (import.meta.hot) {
  import.meta.hot.on('graph:changed', (d: { key: string; deleted?: boolean }) => void externalChange(d.key, !!d.deleted));
}

// For scripted checks in a browser (like `game` / `playerState` on the game page)
(window as unknown as { editor: unknown }).editor = { ...store, registerNodeTypes, pipelineState };

// Pipeline graphs preview their nodes on open and re-run what an edit touches
followEditor(subscribe);

createRoot(document.getElementById('root')!).render(<App />);
void boot();
