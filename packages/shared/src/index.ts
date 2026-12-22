import { z } from 'zod';

// --- Roles & RBAC ---
export const BOARD_ROLES = ['owner', 'editor', 'commenter', 'viewer'] as const;
export const BoardRoleSchema = z.enum(BOARD_ROLES);
export type BoardRole = z.infer<typeof BoardRoleSchema>;

export const SHAREABLE_ROLES = ['editor', 'commenter', 'viewer'] as const;
export const ShareableRoleSchema = z.enum(SHAREABLE_ROLES);
export type ShareableRole = z.infer<typeof ShareableRoleSchema>;

// --- Board Objects ---
export const BOARD_OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
] as const;
export const BoardObjectTypeSchema = z.enum(BOARD_OBJECT_TYPES);
export type BoardObjectType = z.infer<typeof BoardObjectTypeSchema>;

export const PointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});
export type Point = z.infer<typeof PointSchema>;

export const BoardObjectBaseFields = {
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(0).default(160),
  h: z.number().finite().min(0).default(120),
  text: z.string().default(''),
  color: z.string().optional(),
  fill: z.string().optional(),
  stroke: z.string().optional(),
  strokeWidth: z.number().finite().min(0).optional(),
  fontSize: z.number().finite().positive().optional(),
  rotation: z.number().finite().optional(),
  zIndex: z.number().finite().optional(),
  fromId: z.string().optional(),
  toId: z.string().optional(),
  points: z.array(PointSchema).optional(),
  parentId: z.string().optional(),
  title: z.string().optional(),
};

export const CreateBoardObjectSchema = z
  .object(BoardObjectBaseFields)
  .passthrough();
export type CreateBoardObjectInput = z.infer<typeof CreateBoardObjectSchema>;

export const UpdateBoardObjectSchema = z
  .object({
    type: BoardObjectTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().min(0).optional(),
    h: z.number().finite().min(0).optional(),
    text: z.string().optional(),
    color: z.string().optional(),
    fill: z.string().optional(),
    stroke: z.string().optional(),
    strokeWidth: z.number().finite().min(0).optional(),
    fontSize: z.number().finite().positive().optional(),
    rotation: z.number().finite().optional(),
    zIndex: z.number().finite().optional(),
    fromId: z.string().optional(),
    toId: z.string().optional(),
    points: z.array(PointSchema).optional(),
    parentId: z.string().optional(),
    title: z.string().optional(),
  })
  .passthrough()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one field must be provided for update',
  });
export type UpdateBoardObjectInput = z.infer<typeof UpdateBoardObjectSchema>;

export const BoardObjectSchema = z
  .object({
    id: z.string().min(1),
    ...BoardObjectBaseFields,
    createdBy: z.string().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
  })
  .passthrough();
export type BoardObject = z.infer<typeof BoardObjectSchema>;

// --- Auth Payloads ---
export const RegisterSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  password: z.string().min(6).max(128),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});
export type LoginInput = z.infer<typeof LoginSchema>;

// --- Workspace Payloads ---
export const CreateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120),
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;

export const UpdateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120),
});
export type UpdateWorkspaceInput = z.infer<typeof UpdateWorkspaceSchema>;

// --- Board Payloads ---
export const CreateBoardSchema = z.object({
  workspaceId: z.string().uuid().optional(),
  workspace_id: z.string().uuid().optional(),
  title: z.string().min(1).max(200),
});
export type CreateBoardInput = z.infer<typeof CreateBoardSchema>;

export const UpdateBoardSchema = z.object({
  title: z.string().min(1).max(200),
});
export type UpdateBoardInput = z.infer<typeof UpdateBoardSchema>;

// --- Share Link Payloads ---
export const CreateShareLinkSchema = z.object({
  role: ShareableRoleSchema,
  expiresInHours: z.number().positive().max(24 * 365).optional(),
});
export type CreateShareLinkInput = z.infer<typeof CreateShareLinkSchema>;

// --- Version History Payloads ---
export const CreateVersionSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
});
export type CreateVersionInput = z.infer<typeof CreateVersionSchema>;

export interface BoardVersionSummary {
  id: number;
  version: number;
  label: string | null;
  created_at: string;
}

// --- Comments & Notifications Payloads ---
export const CreateCommentSchema = z.object({
  object_id: z.string().min(1).nullable().optional(),
  body: z.string().trim().min(1).max(2000),
});
export type CreateCommentInput = z.infer<typeof CreateCommentSchema>;

export const UpdateCommentSchema = z.object({
  resolved: z.boolean().optional(),
});
export type UpdateCommentInput = z.infer<typeof UpdateCommentSchema>;

export interface BoardComment {
  id: string;
  board_id: string;
  object_id: string | null;
  author_id: string;
  author_name: string;
  author_email: string;
  body: string;
  mentions: string[];
  resolved: boolean;
  created_at: string;
}

export interface UserNotification {
  id: string;
  user_id: string;
  board_id: string;
  board_title?: string;
  comment_id: string | null;
  message: string;
  read: boolean;
  created_at: string;
}

export interface BoardMemberSummary {
  user_id: string;
  name: string;
  email: string;
  role: BoardRole;
}

// --- Eval & API Response Types ---
export interface EvalSessionResponse {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

export interface BoardObjectsResponse {
  objects: BoardObject[];
}

// --- AI Facilitator Queue, Jobs & Operations ---
export const AI_QUEUE_NAME = 'mirro-ai-jobs';
export const AI_APPLY_CHANNEL = 'mirro:ai:apply';
export const AI_EVENTS_CHANNEL = 'mirro:ai:events';
export const AI_SYSTEM_USER_EMAIL = 'ai-facilitator@mirro.local';
export const AI_SYSTEM_USER_NAME = 'Mirro AI Facilitator';

export const AI_JOB_TYPES = ['cluster', 'diagram', 'summary', 'critique'] as const;
export const AiJobTypeSchema = z.enum(AI_JOB_TYPES);
export type AiJobType = z.infer<typeof AiJobTypeSchema>;

export const AI_JOB_STATUSES = ['queued', 'running', 'completed', 'failed'] as const;
export const AiJobStatusSchema = z.enum(AI_JOB_STATUSES);
export type AiJobStatus = z.infer<typeof AiJobStatusSchema>;

export const AI_PROVIDERS = ['gemini', 'fallback'] as const;
export const AiProviderSchema = z.enum(AI_PROVIDERS);
export type AiProvider = z.infer<typeof AiProviderSchema>;

export const CreateAiJobSchema = z.object({
  type: AiJobTypeSchema,
  prompt: z.string().trim().max(2000).optional(),
  selectedIds: z.array(z.string().min(1)).optional(),
  originX: z.number().finite().optional(),
  originY: z.number().finite().optional(),
});
export type CreateAiJobInput = z.infer<typeof CreateAiJobSchema>;

export type AiObjectOperation =
  | {
      op: 'create';
      id: string;
      object: Record<string, unknown>;
    }
  | {
      op: 'update';
      id: string;
      fields: Record<string, unknown>;
    }
  | {
      op: 'delete';
      id: string;
    };

export const AiObjectOperationSchema: z.ZodType<AiObjectOperation> = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('create'),
    id: z.string().min(1),
    object: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('update'),
    id: z.string().min(1),
    fields: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('delete'),
    id: z.string().min(1),
  }),
]);

export interface AiCommentOperation {
  object_id: string | null;
  body: string;
}

export const AiCommentOperationSchema = z.object({
  object_id: z.string().min(1).nullable(),
  body: z.string().min(1).max(4000),
});

export interface AiSummaryResult {
  title: string;
  keyThemes: string[];
  decisions: string[];
  actionItems: string[];
}

export const AiSummaryResultSchema = z.object({
  title: z.string().min(1),
  keyThemes: z.array(z.string()),
  decisions: z.array(z.string()),
  actionItems: z.array(z.string()),
});

export interface AiUndoConflict {
  id: string;
  reason: string;
}

export interface AiUndoOps {
  createdIds: string[];
  updatedBefore: Record<string, Record<string, unknown>>;
  deletedBefore: Record<string, Record<string, unknown>>;
  afterSnapshots?: Record<string, Record<string, unknown>>;
}

export interface AiJobResult {
  provider: AiProvider;
  fallback_reason?: string | null;
  summary?: AiSummaryResult;
  commentsCreated?: number;
  clustersCount?: number;
  nodesCreated?: number;
  undoOps?: AiUndoOps;
  operations?: AiObjectOperation[];
  undone?: boolean;
  lastUndoResult?: {
    revertedIds: string[];
    conflicts: AiUndoConflict[];
  };
}

export interface AiUndoResponse {
  job_id: string;
  undone: boolean;
  revertedIds: string[];
  conflicts: AiUndoConflict[];
  alreadyUndone: boolean;
}

export interface AiApplyMessage {
  jobId: string;
  boardId: string;
  userId: string;
  type: AiJobType;
  provider: AiProvider;
  fallback_reason?: string | null;
  operations: AiObjectOperation[];
  comments: AiCommentOperation[];
  summary?: AiSummaryResult;
  clustersCount?: number;
  nodesCreated?: number;
}

export const AiApplyMessageSchema = z.object({
  jobId: z.string().uuid(),
  boardId: z.string().uuid(),
  userId: z.string().uuid(),
  type: AiJobTypeSchema,
  provider: AiProviderSchema,
  fallback_reason: z.string().nullable().optional(),
  operations: z.array(AiObjectOperationSchema),
  comments: z.array(AiCommentOperationSchema),
  summary: AiSummaryResultSchema.optional(),
  clustersCount: z.number().int().nonnegative().optional(),
  nodesCreated: z.number().int().nonnegative().optional(),
});

export interface AiProgressEvent {
  boardId: string;
  jobId: string;
  type: AiJobType;
  status: AiJobStatus;
  progress: number;
  provider?: AiProvider;
  fallback_reason?: string | null;
  result?: AiJobResult;
  error?: string | null;
  commentsAdded?: boolean;
}

export interface AiJobRecord {
  id: string;
  board_id: string;
  user_id: string;
  type: AiJobType;
  status: AiJobStatus;
  progress: number;
  payload: Record<string, unknown>;
  result: AiJobResult | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}
