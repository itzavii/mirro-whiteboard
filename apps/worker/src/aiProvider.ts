import { randomUUID } from 'crypto';
import { z } from 'zod';
import type {
  AiCommentOperation,
  AiObjectOperation,
  AiProvider,
  AiSummaryResult,
  BoardObject,
} from '@mirro/shared';
import { workerConfig } from './config.js';

// --- Strict Zod Schemas for AI Outputs ---
const ClusterOutputSchema = z.object({
  clusters: z
    .array(
      z.object({
        theme: z.string().min(1).max(80),
        color: z.string().optional(),
        objectIds: z.array(z.string().min(1)),
      }),
    )
    .min(1)
    .max(6),
});

const DiagramOutputSchema = z.object({
  nodes: z
    .array(
      z.object({
        key: z.string().min(1),
        type: z.enum(['rect', 'ellipse', 'frame', 'sticky']).default('rect'),
        label: z.string().min(1).max(120),
        tier: z.number().int().min(0).max(6),
        lane: z.number().int().min(0).max(6),
        color: z.string().optional(),
      }),
    )
    .min(2)
    .max(16),
  edges: z.array(
    z.object({
      from: z.string().min(1),
      to: z.string().min(1),
      label: z.string().optional(),
    }),
  ),
});

const SummaryOutputSchema = z.object({
  title: z.string().min(1).max(100),
  keyThemes: z.array(z.string().min(1)).min(1).max(6),
  decisions: z.array(z.string().min(1)).min(1).max(6),
  actionItems: z.array(z.string().min(1)).min(1).max(6),
});

const CritiqueOutputSchema = z.object({
  overallAssessment: z.string().min(1),
  findings: z
    .array(
      z.object({
        severity: z.enum(['high', 'medium', 'low']),
        targetObjectId: z.string().nullable().optional(),
        title: z.string().min(1),
        recommendation: z.string().min(1),
      }),
    )
    .min(1)
    .max(6),
});

async function callGeminiJson<T>(
  systemPrompt: string,
  userPrompt: string,
  schema: z.ZodType<T>,
  modelOverride?: string,
): Promise<{ ok: true; data: T } | { ok: false; reason: string }> {
  if (!workerConfig.geminiApiKey) {
    return { ok: false, reason: 'missing_api_key' };
  }

  const model = modelOverride ?? workerConfig.geminiModel;
  const endpoint =
    `https://generativelanguage.googleapis.com/v1beta/models/` +
    `${encodeURIComponent(model)}:generateContent` +
    `?key=${encodeURIComponent(workerConfig.geminiApiKey)}`;

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    });

    if (!res.ok) {
      if (res.status === 404 && !modelOverride && model !== 'gemini-2.5-flash') {
        return callGeminiJson(systemPrompt, userPrompt, schema, 'gemini-2.5-flash');
      }
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        reason: `gemini_http_${res.status}: ${errText.slice(0, 120)}`,
      };
    }

    const payload = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> };
      }>;
    };
    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return { ok: false, reason: 'empty_gemini_response' };
    }

    const cleaned = rawText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/i, '');

    const parsedJson = JSON.parse(cleaned) as unknown;
    const validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      return { ok: false, reason: 'schema_validation_failed' };
    }
    return { ok: true, data: validated.data };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'gemini_fetch_error',
    };
  }
}

function findFreeOrigin(
  objects: BoardObject[],
  preferredX?: number,
  preferredY?: number,
): { x: number; y: number } {
  if (objects.length === 0) {
    return { x: preferredX ?? 100, y: preferredY ?? 100 };
  }
  let maxX = -Infinity;
  let minY = Infinity;
  for (const obj of objects) {
    maxX = Math.max(maxX, (obj.x ?? 0) + (obj.w ?? 180));
    minY = Math.min(minY, obj.y ?? 0);
  }
  return {
    x: preferredX !== undefined && maxX < preferredX ? preferredX : maxX + 140,
    y: Number.isFinite(minY) ? minY : (preferredY ?? 100),
  };
}

// --- M6(a): Cluster Stickies ---
const CLUSTER_PALETTE = [
  { frameFill: 'rgba(238, 242, 255, 0.7)', sticky: '#DDD6FE' },
  { frameFill: 'rgba(236, 253, 245, 0.7)', sticky: '#BBF7D0' },
  { frameFill: 'rgba(254, 249, 195, 0.7)', sticky: '#FEF08A' },
  { frameFill: 'rgba(224, 242, 254, 0.7)', sticky: '#BAE6FD' },
  { frameFill: 'rgba(254, 226, 226, 0.7)', sticky: '#FECACA' },
  { frameFill: 'rgba(241, 245, 249, 0.7)', sticky: '#E2E8F0' },
];

function heuristicCluster(stickies: BoardObject[]) {
  const buckets: Array<{ theme: string; keywords: RegExp; items: BoardObject[] }> = [
    {
      theme: 'Backend & Infrastructure',
      keywords: /\b(api|backend|db|database|postgres|redis|server|auth|queue|worker|cache|endpoint|latency|websocket|sync)\b/i,
      items: [],
    },
    {
      theme: 'UI & Canvas Experience',
      keywords: /\b(ui|ux|canvas|design|button|toolbar|layout|color|drag|zoom|pan|cursor|frontend|react|css|modal)\b/i,
      items: [],
    },
    {
      theme: 'Product & Collaboration',
      keywords: /\b(user|share|comment|mention|team|workflow|template|export|onboarding|retro|feature|voice)\b/i,
      items: [],
    },
    {
      theme: 'Reliability & Testing',
      keywords: /\b(test|bug|perf|benchmark|monitor|error|security|rbac|offline|retry|scale)\b/i,
      items: [],
    },
  ];

  const unmatched: BoardObject[] = [];
  for (const s of stickies) {
    const text = s.text ?? '';
    const found = buckets.find((b) => b.keywords.test(text));
    if (found) found.items.push(s);
    else unmatched.push(s);
  }

  const active = buckets
    .filter((b) => b.items.length > 0)
    .map((b) => ({ theme: b.theme, items: b.items }));

  if (unmatched.length > 0) {
    if (active.length === 0 && unmatched.length >= 2) {
      const mid = Math.ceil(unmatched.length / 2);
      active.push({ theme: 'Theme 1: Core Ideas', items: unmatched.slice(0, mid) });
      active.push({ theme: 'Theme 2: Follow-ups', items: unmatched.slice(mid) });
    } else {
      active.push({ theme: 'General Ideas', items: unmatched });
    }
  }

  if (active.length === 1 && active[0].items.length >= 2) {
    const all = active[0].items;
    const mid = Math.ceil(all.length / 2);
    return [
      { theme: active[0].theme, objectIds: all.slice(0, mid).map((o) => o.id) },
      { theme: 'Secondary Group', objectIds: all.slice(mid).map((o) => o.id) },
    ];
  }

  return active.map((g) => ({
    theme: g.theme,
    objectIds: g.items.map((o) => o.id),
  }));
}

export async function generateClusterOps(
  allObjects: BoardObject[],
  selectedIds?: string[],
): Promise<{
  provider: AiProvider;
  fallbackReason: string | null;
  operations: AiObjectOperation[];
  clustersCount: number;
}> {
  const selectedSet =
    selectedIds && selectedIds.length > 0 ? new Set(selectedIds) : null;
  const stickies = allObjects.filter(
    (o) => o.type === 'sticky' && (!selectedSet || selectedSet.has(o.id)),
  );

  if (stickies.length === 0) {
    return {
      provider: 'fallback',
      fallbackReason: 'no_stickies_on_board',
      operations: [],
      clustersCount: 0,
    };
  }

  const stickyById = new Map(stickies.map((s) => [s.id, s]));
  const geminiRes = await callGeminiJson(
    'You group sticky notes on a collaborative whiteboard into 2-6 concise themes. Return JSON matching { "clusters": [{ "theme": string, "objectIds": string[] }] }. Include every provided sticky id exactly once.',
    JSON.stringify(
      stickies.map((s) => ({ id: s.id, text: s.text || '(empty)' })),
    ),
    ClusterOutputSchema,
  );

  let provider: AiProvider = 'fallback';
  let fallbackReason: string | null = geminiRes.ok ? null : geminiRes.reason;
  let rawClusters: Array<{ theme: string; objectIds: string[] }>;

  if (geminiRes.ok) {
    provider = 'gemini';
    const seen = new Set<string>();
    rawClusters = geminiRes.data.clusters
      .map((c) => {
        const validIds = c.objectIds.filter((id) => {
          if (!stickyById.has(id) || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        return { theme: c.theme, objectIds: validIds };
      })
      .filter((c) => c.objectIds.length > 0);

    const remaining = stickies.filter((s) => !seen.has(s.id)).map((s) => s.id);
    if (remaining.length > 0) {
      if (rawClusters.length > 0) {
        rawClusters[0].objectIds.push(...remaining);
      } else {
        rawClusters = heuristicCluster(stickies);
        provider = 'fallback';
        fallbackReason = 'empty_gemini_clusters';
      }
    }
  } else {
    rawClusters = heuristicCluster(stickies);
  }

  // Compute neat, non-overlapping frame layout around stickies' average origin
  const minX = Math.min(...stickies.map((s) => s.x));
  const minY = Math.min(...stickies.map((s) => s.y));
  const baseX = Number.isFinite(minX) ? minX : 100;
  const baseY = Number.isFinite(minY) ? minY : 100;

  const operations: AiObjectOperation[] = [];
  const stickyW = 190;
  const stickyH = 140;
  const pad = 28;
  const gap = 18;
  const maxColsPerFrame = 2;
  const frameGapX = 48;
  const frameGapY = 64;

  let cursorX = baseX;
  let cursorY = baseY;
  let rowMaxH = 0;

  rawClusters.forEach((cluster, idx) => {
    const palette = CLUSTER_PALETTE[idx % CLUSTER_PALETTE.length];
    const cols = Math.min(maxColsPerFrame, Math.max(1, cluster.objectIds.length));
    const rows = Math.ceil(cluster.objectIds.length / cols);
    const frameW = pad * 2 + cols * stickyW + (cols - 1) * gap;
    const frameH = pad * 2 + rows * stickyH + (rows - 1) * gap;

    if (idx > 0 && idx % 3 === 0) {
      cursorX = baseX;
      cursorY += rowMaxH + frameGapY;
      rowMaxH = 0;
    }

    const frameId = randomUUID();
    const now = new Date().toISOString();
    operations.push({
      op: 'create',
      id: frameId,
      object: {
        id: frameId,
        type: 'frame',
        x: cursorX,
        y: cursorY,
        w: frameW,
        h: frameH,
        title: cluster.theme,
        text: cluster.theme,
        fill: palette.frameFill,
        createdAt: now,
        updatedAt: now,
      },
    });

    cluster.objectIds.forEach((stickyId, sIdx) => {
      const col = sIdx % cols;
      const row = Math.floor(sIdx / cols);
      operations.push({
        op: 'update',
        id: stickyId,
        fields: {
          x: cursorX + pad + col * (stickyW + gap),
          y: cursorY + pad + row * (stickyH + gap),
          w: stickyW,
          h: stickyH,
          color: palette.sticky,
          parentId: frameId,
        },
      });
    });

    cursorX += frameW + frameGapX;
    rowMaxH = Math.max(rowMaxH, frameH);
  });

  return {
    provider,
    fallbackReason,
    operations,
    clustersCount: rawClusters.length,
  };
}

// --- M6(b): Text to Diagram ---
function heuristicDiagram(prompt: string): z.infer<typeof DiagramOutputSchema> {
  const lower = prompt.toLowerCase();
  if (lower.includes('url') && lower.includes('short')) {
    return {
      nodes: [
        { key: 'client', type: 'ellipse', label: 'Browser / Client', tier: 0, lane: 1, color: '#E0F2FE' },
        { key: 'gateway', type: 'rect', label: 'API Gateway & Rate Limiter', tier: 1, lane: 1, color: '#EEF2FF' },
        { key: 'service', type: 'rect', label: 'URL Shortener Service (Base62)', tier: 2, lane: 1, color: '#F0FDF4' },
        { key: 'cache', type: 'rect', label: 'Redis Hot Redirect Cache', tier: 3, lane: 0, color: '#FEF2F2' },
        { key: 'db', type: 'rect', label: 'PostgreSQL / Sharded URL Store', tier: 3, lane: 1, color: '#FEFCE8' },
        { key: 'queue', type: 'rect', label: 'Kafka + Click Analytics Worker', tier: 3, lane: 2, color: '#F3E8FF' },
      ],
      edges: [
        { from: 'client', to: 'gateway' },
        { from: 'gateway', to: 'service' },
        { from: 'service', to: 'cache' },
        { from: 'service', to: 'db' },
        { from: 'service', to: 'queue' },
      ],
    };
  }

  return {
    nodes: [
      { key: 'client', type: 'ellipse', label: 'Web / Mobile Client', tier: 0, lane: 1, color: '#E0F2FE' },
      { key: 'edge', type: 'rect', label: 'Load Balancer & Auth', tier: 1, lane: 1, color: '#EEF2FF' },
      { key: 'core', type: 'rect', label: `${prompt.slice(0, 36) || 'Core'} API Service`, tier: 2, lane: 1, color: '#F0FDF4' },
      { key: 'cache', type: 'rect', label: 'Redis Cache & Pub/Sub', tier: 3, lane: 0, color: '#FEF2F2' },
      { key: 'db', type: 'rect', label: 'Primary PostgreSQL DB', tier: 3, lane: 1, color: '#FEFCE8' },
      { key: 'worker', type: 'rect', label: 'Async Background Worker', tier: 3, lane: 2, color: '#F3E8FF' },
    ],
    edges: [
      { from: 'client', to: 'edge' },
      { from: 'edge', to: 'core' },
      { from: 'core', to: 'cache' },
      { from: 'core', to: 'db' },
      { from: 'core', to: 'worker' },
    ],
  };
}

export async function generateDiagramOps(
  allObjects: BoardObject[],
  prompt: string,
  originX?: number,
  originY?: number,
): Promise<{
  provider: AiProvider;
  fallbackReason: string | null;
  operations: AiObjectOperation[];
  nodesCreated: number;
}> {
  const cleanPrompt = prompt.trim() || 'System Architecture';
  const geminiRes = await callGeminiJson(
    'You generate clean software/system architecture diagrams as JSON. Return { "nodes": [{ "key": string, "type": "rect"|"ellipse"|"sticky", "label": string, "tier": 0..5, "lane": 0..4, "color": "#hex" }], "edges": [{ "from": key, "to": key }] }. Arrange tiers left-to-right (0=clients, 1=gateway, 2=services, 3=storage/async).',
    `Create an architecture diagram for: ${cleanPrompt}`,
    DiagramOutputSchema,
  );

  const provider: AiProvider = geminiRes.ok ? 'gemini' : 'fallback';
  const fallbackReason: string | null = geminiRes.ok ? null : geminiRes.reason;
  const spec = geminiRes.ok ? geminiRes.data : heuristicDiagram(cleanPrompt);

  const start = findFreeOrigin(allObjects, originX, originY);
  const tierSpacing = 270;
  const laneSpacing = 150;
  const nodeW = 200;
  const nodeH = 95;
  const pad = 40;

  const keyToId = new Map<string, string>();
  const keyToCoords = new Map<string, { x: number; y: number; w: number; h: number }>();
  const operations: AiObjectOperation[] = [];
  const now = new Date().toISOString();

  let maxTier = 0;
  let maxLane = 0;
  for (const n of spec.nodes) {
    maxTier = Math.max(maxTier, n.tier);
    maxLane = Math.max(maxLane, n.lane);
  }

  const frameId = randomUUID();
  operations.push({
    op: 'create',
    id: frameId,
    object: {
      id: frameId,
      type: 'frame',
      x: start.x,
      y: start.y,
      w: pad * 2 + (maxTier + 1) * tierSpacing - (tierSpacing - nodeW),
      h: pad * 2 + (maxLane + 1) * laneSpacing - (laneSpacing - nodeH),
      title: `Architecture: ${cleanPrompt.slice(0, 48)}`,
      text: `Architecture: ${cleanPrompt.slice(0, 48)}`,
      fill: 'rgba(241, 245, 249, 0.55)',
      createdAt: now,
      updatedAt: now,
    },
  });

  for (const n of spec.nodes) {
    const id = randomUUID();
    const nx = start.x + pad + n.tier * tierSpacing;
    const ny = start.y + pad + n.lane * laneSpacing;
    keyToId.set(n.key, id);
    keyToCoords.set(n.key, { x: nx, y: ny, w: nodeW, h: nodeH });

    operations.push({
      op: 'create',
      id,
      object: {
        id,
        type: n.type,
        x: nx,
        y: ny,
        w: nodeW,
        h: nodeH,
        text: n.label,
        fill: n.color ?? '#FFFFFF',
        stroke: '#334155',
        parentId: frameId,
        createdAt: now,
        updatedAt: now,
      },
    });
  }

  for (const edge of spec.edges) {
    const fromId = keyToId.get(edge.from);
    const toId = keyToId.get(edge.to);
    const fromBox = keyToCoords.get(edge.from);
    const toBox = keyToCoords.get(edge.to);
    if (!fromId || !toId || !fromBox || !toBox) continue;

    const connId = randomUUID();
    const x1 = fromBox.x + fromBox.w;
    const y1 = fromBox.y + fromBox.h / 2;
    const x2 = toBox.x;
    const y2 = toBox.y + toBox.h / 2;

    operations.push({
      op: 'create',
      id: connId,
      object: {
        id: connId,
        type: 'connector',
        x: x1,
        y: y1,
        w: x2 - x1,
        h: y2 - y1,
        fromId,
        toId,
        text: edge.label ?? '',
        stroke: '#4F46E5',
        createdAt: now,
        updatedAt: now,
      },
    });
  }

  return {
    provider,
    fallbackReason,
    operations,
    nodesCreated: spec.nodes.length,
  };
}

// --- M6(c): Board Summary ---
function heuristicSummary(objects: BoardObject[]): AiSummaryResult {
  const texts = objects
    .map((o) => (o.title || o.text || '').trim())
    .filter(Boolean);

  const keyThemes = Array.from(
    new Set(
      objects
        .filter((o) => o.type === 'frame' && (o.title || o.text))
        .map((o) => (o.title || o.text || '').trim()),
    ),
  ).slice(0, 4);

  if (keyThemes.length === 0) {
    keyThemes.push(
      `${objects.length} board objects captured`,
      ...texts.slice(0, 3),
    );
  }

  const decisionCandidates = texts.filter((t) =>
    /\b(decid|agree|use|adopt|choose|architecture|postgres|redis|yjs)\b/i.test(t),
  );
  const actionCandidates = texts.filter((t) =>
    /\b(todo|action|build|add|fix|test|ship|implement|review|next)\b/i.test(t),
  );

  return {
    title: 'Board Summary',
    keyThemes: keyThemes.slice(0, 5),
    decisions:
      decisionCandidates.length > 0
        ? decisionCandidates.slice(0, 4)
        : ['Align team on core board structure and ownership'],
    actionItems:
      actionCandidates.length > 0
        ? actionCandidates.slice(0, 4)
        : ['Assign owners to open items and review next checkpoint'],
  };
}

export async function generateSummaryOps(
  allObjects: BoardObject[],
  originX?: number,
  originY?: number,
): Promise<{
  provider: AiProvider;
  fallbackReason: string | null;
  summary: AiSummaryResult;
  operations: AiObjectOperation[];
}> {
  const textEntries = allObjects
    .map((o) => ({ id: o.id, type: o.type, text: (o.title || o.text || '').trim() }))
    .filter((o) => o.text.length > 0);

  const geminiRes = await callGeminiJson(
    'Summarize the whiteboard into concise JSON: { "title": string, "keyThemes": string[], "decisions": string[], "actionItems": string[] }.',
    JSON.stringify(textEntries.slice(0, 120)),
    SummaryOutputSchema,
  );

  const provider: AiProvider = geminiRes.ok ? 'gemini' : 'fallback';
  const fallbackReason: string | null = geminiRes.ok ? null : geminiRes.reason;
  const summary: AiSummaryResult = geminiRes.ok
    ? geminiRes.data
    : heuristicSummary(allObjects);

  const start = findFreeOrigin(allObjects, originX, originY);
  const now = new Date().toISOString();
  const frameId = randomUUID();

  const sections = [
    { title: 'Key Themes', color: '#DDD6FE', items: summary.keyThemes },
    { title: 'Decisions', color: '#BBF7D0', items: summary.decisions },
    { title: 'Action Items', color: '#BAE6FD', items: summary.actionItems },
  ];

  const operations: AiObjectOperation[] = [
    {
      op: 'create',
      id: frameId,
      object: {
        id: frameId,
        type: 'frame',
        x: start.x,
        y: start.y,
        w: 820,
        h: 320,
        title: summary.title,
        text: summary.title,
        fill: 'rgba(248, 250, 252, 0.9)',
        createdAt: now,
        updatedAt: now,
      },
    },
  ];

  sections.forEach((sec, idx) => {
    const cardId = randomUUID();
    const text = `${sec.title}\n\n${sec.items.map((item) => `• ${item}`).join('\n')}`;
    operations.push({
      op: 'create',
      id: cardId,
      object: {
        id: cardId,
        type: 'sticky',
        x: start.x + 25 + idx * 265,
        y: start.y + 30,
        w: 245,
        h: 260,
        text,
        color: sec.color,
        parentId: frameId,
        createdAt: now,
        updatedAt: now,
      },
    });
  });

  return { provider, fallbackReason, summary, operations };
}

// --- Bonus: Critique System Design ---
function heuristicCritique(objects: BoardObject[]) {
  const archNodes = objects.filter((o) => o.type !== 'connector' && o.type !== 'frame');
  const allText = archNodes.map((o) => (o.text || o.title || '').toLowerCase()).join(' | ');
  const findings: Array<{
    severity: 'high' | 'medium' | 'low';
    targetObjectId: string | null;
    title: string;
    recommendation: string;
  }> = [];

  const gatewayNode = archNodes.find((o) =>
    /gateway|api|load|edge|service/i.test(o.text || ''),
  );
  const dbNode = archNodes.find((o) => /postgres|sql|db|store|mongo/i.test(o.text || ''));
  const firstNode = archNodes[0] ?? null;

  if (!/rate.?limit|throttl|waf/i.test(allText)) {
    findings.push({
      severity: 'high',
      targetObjectId: gatewayNode?.id ?? firstNode?.id ?? null,
      title: 'Missing Rate Limiting / Abuse Protection',
      recommendation:
        'Add token-bucket rate limiting at the API gateway (e.g. Redis sliding window) to prevent burst traffic or scraping from overwhelming downstream services.',
    });
  }

  if (!/cache|redis|cdn/i.test(allText)) {
    findings.push({
      severity: 'high',
      targetObjectId: dbNode?.id ?? firstNode?.id ?? null,
      title: 'Read Hot-Spot Without Caching Layer',
      recommendation:
        'Introduce a read-through Redis cache or CDN edge caching in front of primary storage to keep p99 read latency low under skewed traffic.',
    });
  }

  if (!/replica|shard|failover|backup/i.test(allText)) {
    findings.push({
      severity: 'medium',
      targetObjectId: dbNode?.id ?? firstNode?.id ?? null,
      title: 'Database Single Point of Failure',
      recommendation:
        'Configure synchronous standby replication / read replicas and connection pooling (PgBouncer) so primary node failover does not cause full downtime.',
    });
  }

  if (!/monitor|metric|observ|log|trace|alert/i.test(allText)) {
    findings.push({
      severity: 'low',
      targetObjectId: firstNode?.id ?? null,
      title: 'Missing Observability & Dead-Letter Handling',
      recommendation:
        'Emit structured latency/error metrics (OpenTelemetry) and add dead-letter queues (DLQ) for async workers so failed jobs are inspectable and replayable.',
    });
  }

  return findings;
}

export async function generateCritiqueComments(
  allObjects: BoardObject[],
): Promise<{
  provider: AiProvider;
  fallbackReason: string | null;
  comments: AiCommentOperation[];
}> {
  const compactNodes = allObjects.slice(0, 80).map((o) => ({
    id: o.id,
    type: o.type,
    text: o.title || o.text || '',
    fromId: o.fromId,
    toId: o.toId,
  }));

  const geminiRes = await callGeminiJson(
    'You are a Principal Systems Architect reviewing a whiteboard architecture diagram. Identify bottlenecks, single points of failure, missing caches/rate-limiters/observability. Return JSON { "overallAssessment": string, "findings": [{ "severity": "high"|"medium"|"low", "targetObjectId": string|null, "title": string, "recommendation": string }] }. Use valid object ids from the input when attaching to a component.',
    JSON.stringify(compactNodes),
    CritiqueOutputSchema,
  );

  const validIds = new Set(allObjects.map((o) => o.id));
  const provider: AiProvider = geminiRes.ok ? 'gemini' : 'fallback';
  const fallbackReason: string | null = geminiRes.ok ? null : geminiRes.reason;
  const findings = geminiRes.ok
    ? geminiRes.data.findings.map((f) => ({
        ...f,
        targetObjectId:
          f.targetObjectId && validIds.has(f.targetObjectId)
            ? f.targetObjectId
            : null,
      }))
    : heuristicCritique(allObjects);

  const comments: AiCommentOperation[] = findings.map((f) => ({
    object_id: f.targetObjectId ?? null,
    body: `[AI Critique • ${f.severity.toUpperCase()}] ${f.title}: ${f.recommendation}`,
  }));

  return { provider, fallbackReason, comments };
}
