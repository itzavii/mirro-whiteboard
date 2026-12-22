export type ToolType =
  | 'select'
  | 'hand'
  | 'sticky'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'connector'
  | 'frame';

export interface Camera {
  panX: number;
  panY: number;
  zoom: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export interface AwarenessState {
  user?: {
    id: string;
    name: string;
    color: string;
  };
  cursor?: {
    x: number;
    y: number;
  };
}

export const COLOR_PALETTE = [
  { name: 'Butter', value: '#FEF08A' },
  { name: 'Coral', value: '#FECACA' },
  { name: 'Mint', value: '#BBF7D0' },
  { name: 'Sky', value: '#BAE6FD' },
  { name: 'Lavender', value: '#DDD6FE' },
  { name: 'Slate', value: '#E2E8F0' },
  { name: 'White', value: '#FFFFFF' },
];

export const COLLABORATOR_COLORS = [
  '#4F46E5',
  '#0EA5E9',
  '#10B981',
  '#F59E0B',
  '#EC4899',
  '#8B5CF6',
  '#EF4444',
  '#14B8A6',
];

export function pickUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i += 1) {
    hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  }
  return COLLABORATOR_COLORS[Math.abs(hash) % COLLABORATOR_COLORS.length];
}
