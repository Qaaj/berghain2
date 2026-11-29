// Public API of the asset pipeline evaluator, for the CLI, the MCP server and the editor's Vite plugin.
//
//   evaluateGraph('pipeline:npc')                          everything, from cache where possible
//   evaluateGraph('experiments', { regenerate: ['gen'] })  call the provider for node 'gen' (costs money)
//   listVariants('experiments', 'gen') / pin('experiments', 'gen', 2)
//   estimateCost('experiments', ['gen'])                   before asking the user to confirm a Generate
//   importMap('street', '~/Downloads/map.zip')              wire a Sprite Fusion export into the street's pick
//
// Call stopWorker() when done so the Python worker exits and Node can too.

import '../../../src/graph/pipeline-nodes';

export {
  evaluate,
  evaluateAll,
  evaluateGraph,
  estimateCost,
  listVariants,
  pin,
  unpin,
  topoOrder,
  type CostEstimate,
  type EvalOptions,
  type EvalResult,
  type NodeResult,
  type NodeStatus,
  type OutputInfo,
  type Sidecar,
  type VariantList,
  type VariantRun,
} from './evaluate';
export { pipelineValidator, unownedFiles } from './validate';
export { stopWorker } from './worker';
export { hasLevels, importMap, type ImportResult } from './levels';

import { evaluateGraph, type NodeResult } from './evaluate';

// One node's value (evaluating only what it depends on, never calling a provider)
export async function getNodeOutput(key: string, nodeId: string): Promise<NodeResult> {
  const r = await evaluateGraph(key, { nodes: [nodeId] });
  return r.nodes[nodeId];
}
