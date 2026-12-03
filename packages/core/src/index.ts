export interface Scene { type: 'excalidraw'; version: 2; source: string; elements: Record<string, unknown>[]; appState: Record<string, unknown>; files: Record<string, unknown> }
export interface DrawingRecord { id: string; slug: string; title: string; revision: string; revisionSequence: number; createdAt: string; updatedAt: string; canonicalPath: string }
export interface Drawing { record: DrawingRecord; scene: Scene }
export class DrawingError extends Error { constructor(message: string, public status = 400, public details?: unknown) { super(message); } }
export function validateScene(input: unknown): Scene {
  if (!input || typeof input !== 'object') throw new DrawingError('Expected an Excalidraw scene');
  const s = input as Record<string, unknown>;
  if (s.type !== 'excalidraw' || !Array.isArray(s.elements) || !s.appState || typeof s.appState !== 'object' || Array.isArray(s.appState) || !s.files || typeof s.files !== 'object' || Array.isArray(s.files)) throw new DrawingError('Invalid Excalidraw scene');
  const ids = new Set<string>();
  for (const e of s.elements) {
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || typeof e.type !== 'string' || ids.has(e.id)) throw new DrawingError('Elements require unique IDs and types');
    ids.add(e.id);
  }
  return { ...s, type: 'excalidraw', version: 2, source: 'clawdraw', elements: s.elements, appState: s.appState, files: s.files } as Scene;
}
export const emptyScene = (): Scene => ({ type: 'excalidraw', version: 2, source: 'clawdraw', elements: [], appState: { viewBackgroundColor: '#ffffff' }, files: {} });
export { applyOperations, diffScenes, semanticScene, stable, validateMutation } from './operations.ts';
export { diagramOperations, summarizeDiagram, type DiagramPatch, type DiagramNodeInput, type DiagramEdgeInput } from './diagram.ts';
