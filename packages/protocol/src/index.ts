import type { Scene } from '../../core/src/index.ts';
export interface MutationSource { source: 'human' | 'session' | 'cli' | 'import' | 'filesystem'; sourceSessionId?: string; provider?: string; providerSessionId?: string }
export interface SaveRequest extends Partial<MutationSource> { baseRevision: string; scene: unknown; clientMutationId: string }
export interface ElementStyle { strokeColor?: string; backgroundColor?: string; fillStyle?: 'hachure' | 'cross-hatch' | 'solid'; strokeWidth?: number; roughness?: number; opacity?: number }
export type DrawingOperation =
  | { type: 'add_shape'; id: string; shape: 'rectangle' | 'ellipse' | 'diamond'; x: number; y: number; width: number; height: number; style?: ElementStyle; semanticId?: string }
  | { type: 'add_text'; id: string; text: string; x: number; y: number; fontSize?: number; style?: ElementStyle; semanticId?: string }
  | { type: 'connect'; id: string; fromId: string; toId: string; style?: ElementStyle; semanticId?: string }
  | { type: 'update_element'; id: string; patch: Record<string, unknown> }
  | { type: 'move_elements'; ids: string[]; dx: number; dy: number }
  | { type: 'delete_element'; id: string }
  | { type: 'group_elements'; ids: string[]; groupId: string }
  | { type: 'set_drawing_properties'; properties: { viewBackgroundColor?: string; gridSize?: number | null } }
  | { type: 'replace_scene'; scene: Scene };
export interface DrawingMutation extends Partial<MutationSource> { drawingId: string; baseRevision: string; operations: DrawingOperation[]; clientMutationId: string }
export interface SceneDiff { added: string[]; updated: string[]; deleted: string[]; properties: string[]; files: string[]; orderChanged: boolean }
export interface DrawingEvent extends MutationSource { eventId: string; timestamp: string; type: 'drawing.saved'; drawingId: string; revision: string; parentRevision: string | null; clientMutationId: string; changes: SceneDiff }
export interface DrawingConflict { code: 'revision_conflict'; currentRevision: string; baseRevision: string; conflictingElementIds: string[]; conflictingProperties: string[]; changes: SceneDiff }
