export type ActionRequest = { action: 'use' | 'arm' | 'sweep'; mode: 'preview' | 'apply'; strategy?: string; surface?: string; desk?: string; arms?: Record<string, string>; previewId?: string };
export type ActionReply = { ok: boolean; command: string; result: unknown; previewId?: string; expiresAt?: string; exitCode: number };
export async function runAction(body: ActionRequest, fetcher: typeof fetch = fetch): Promise<ActionReply> {
  const response = await fetcher('/api/modules/gateway/actions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let value: unknown;
  try { value = await response.json(); } catch { throw new Error('Invalid action response'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid action response');
  const result = value as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : `Action failed (${response.status})`);
  if (typeof result.ok !== 'boolean' || typeof result.command !== 'string' || typeof result.exitCode !== 'number') throw new Error('Invalid action response');
  return result as ActionReply;
}
