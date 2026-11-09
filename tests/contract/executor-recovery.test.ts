import { describe, expect, it, vi } from 'vitest';
import { ExecutionService } from '../../apps/api/src/execution/execution.service';

function serviceWith(prisma: { run: { updateMany: ReturnType<typeof vi.fn> } }, recover = true) {
  return new ExecutionService(
    prisma as never,
    {} as never,
    {
      RUN_RECOVER_STALE: recover,
      EXECUTOR_LEASE_MS: 30_000,
      EXECUTOR_HEARTBEAT_MS: 5_000,
    } as never,
    {} as never,
  );
}

describe('executor lease recovery', () => {
  it('marks only active expired or legacy stale runs as recovered', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    await serviceWith({ run: { updateMany } }).recoverStaleRuns();
    const [args] = updateMany.mock.calls[0];
    expect(args.where.status.in).toEqual(['queued', 'running']);
    expect(args.where.OR).toHaveLength(2);
    expect(args.data.errorCode).toBe('RECOVERED_AFTER_RESTART');
    expect(args.data.status).toBe('failed');
  });

  it('does not touch the database when recovery is disabled', async () => {
    const updateMany = vi.fn();
    expect(await serviceWith({ run: { updateMany } }, false).recoverStaleRuns()).toBe(0);
    expect(updateMany).not.toHaveBeenCalled();
  });
});
