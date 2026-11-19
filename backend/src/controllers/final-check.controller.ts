import type { Response } from 'express';
import { auditLog } from '../lib/audit.js';
import { childLogger } from '../lib/logger.js';
import type { AdminRequest } from '../middleware/admin.middleware.js';
import { isUuid } from '../services/review/review.service.js';
import * as finalCheck from '../services/pipeline-v2/final-check.service.js';

/**
 * The supervisor's final check (decision D2): admins see every held v2 paper
 * and release, edit, retry or refund it. Each action is audited by paper id
 * and action name only; the paper's text never goes into the audit log.
 */

const log = childLogger('final-check');

function handle(res: Response, err: unknown, fallback: string) {
  if (err instanceof finalCheck.FinalCheckError) return res.status(err.status).json({ error: err.message });
  log.error({ err: (err as Error)?.name ?? 'Error' }, fallback);
  return res.status(500).json({ error: fallback });
}

function paperIdOf(req: AdminRequest, res: Response): string | null {
  const id = req.params.id as string;
  if (isUuid(id)) return id;
  res.status(404).json({ error: 'Not found' });
  return null;
}

function audit(req: AdminRequest, paperId: string, action: string, extra: Record<string, unknown> = {}) {
  void auditLog({
    event: 'ADMIN_ACTION',
    actorId: req.admin?.id,
    actorEmail: req.admin?.phone,
    targetType: 'paper',
    targetId: paperId,
    metadata: { action, ...extra },
    ip: req.ip,
    userAgent: req.get('user-agent') ?? undefined,
  });
}

export async function list(_req: AdminRequest, res: Response) {
  try {
    res.json({ papers: await finalCheck.listFinalCheck() });
  } catch (err) {
    handle(res, err, 'Could not load the final check');
  }
}

export async function detail(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id) return;
  try {
    res.json(await finalCheck.finalCheckDetail(id));
  } catch (err) {
    handle(res, err, 'Could not load this paper');
  }
}

export async function release(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id || !req.admin) return;
  try {
    await finalCheck.releasePaper(id, req.admin.id);
    audit(req, id, 'final_check_release');
    res.json({ status: 'completed' });
  } catch (err) {
    handle(res, err, 'Could not release this paper');
  }
}

export async function saveEdit(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id || !req.admin) return;
  const text = (req.body as { content?: unknown } | undefined)?.content;
  if (typeof text !== 'string') return res.status(400).json({ error: 'content must be text' });
  try {
    await finalCheck.saveSupervisorEdit(id, req.admin.id, text);
    audit(req, id, 'final_check_edit', { length: text.length });
    res.json({ saved: true });
  } catch (err) {
    handle(res, err, 'Could not save the edit');
  }
}

export async function refund(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id) return;
  try {
    const outcome = await finalCheck.refundHeldPaper(id);
    audit(req, id, 'final_check_refund', { outcome });
    res.json({ status: 'failed', refund: outcome });
  } catch (err) {
    handle(res, err, 'Could not refund this paper');
  }
}

export async function retry(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id) return;
  try {
    await finalCheck.retryHeldPaper(id);
    audit(req, id, 'final_check_retry');
    res.json({ status: 'processing' });
  } catch (err) {
    handle(res, err, 'Could not retry this paper');
  }
}

/** A privacy flag answered: { status: 'cleared' | 'fixed' }. Audited by flag id and answer only. */
export async function resolveFlag(req: AdminRequest, res: Response) {
  const id = paperIdOf(req, res);
  if (!id || !req.admin) return;
  const flagId = req.params.flagId as string;
  if (!isUuid(flagId)) return res.status(404).json({ error: 'Flag not found' });
  const status = (req.body as { status?: unknown } | undefined)?.status;
  if (status !== 'cleared' && status !== 'fixed') return res.status(400).json({ error: 'status must be cleared or fixed' });
  try {
    await finalCheck.resolvePrivacyFlag(id, flagId, req.admin.id, status);
    audit(req, id, 'privacy_flag_resolved', { flagId, status });
    res.json({ status });
  } catch (err) {
    handle(res, err, 'Could not update this flag');
  }
}
