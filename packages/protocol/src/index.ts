export interface SaveRequest { baseRevision: string; scene: unknown; clientMutationId: string }
export interface DrawingEvent { eventId: string; timestamp: string; type: 'drawing.saved'; drawingId: string; revision: string; parentRevision: string | null; source: 'human' | 'cli' | 'import' | 'filesystem'; clientMutationId: string }
// The operation contract is reserved here; execution belongs to Milestone 2.
export type DrawingOperation = { type: 'add_shape' | 'add_text' | 'connect' | 'update_element' | 'move_elements' | 'delete_element' | 'group_elements' | 'set_drawing_properties' | 'replace_scene'; [key: string]: unknown };
