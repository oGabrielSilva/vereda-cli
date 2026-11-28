import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installKeyCancelGuard } from '../src/runtime/key-cancel-guard.js';

function fakeProcess(): EventEmitter & { exitCode?: number | string | undefined } {
  return new EventEmitter();
}

function fakeTtyInput(): EventEmitter & { isTTY: boolean } {
  return Object.assign(new EventEmitter(), { isTTY: true });
}

describe('installKeyCancelGuard', () => {
  it('turns the exit(0) that @clack/core does on Ctrl+C into exit code 130', () => {
    const proc = fakeProcess();
    const input = fakeTtyInput();
    const onCancel = vi.fn();
    installKeyCancelGuard({ input, proc, isArmed: () => true, onCancel });

    input.emit('keypress', '\x03', { name: 'c', ctrl: true });
    proc.exitCode = 0;
    proc.emit('exit', 0);

    expect(onCancel).toHaveBeenCalledOnce();
    expect(proc.exitCode).toBe(130);
  });

  it('runs before listeners that were attached earlier (prepended)', () => {
    const proc = fakeProcess();
    const input = fakeTtyInput();
    const order: string[] = [];
    input.on('keypress', () => order.push('clack'));
    installKeyCancelGuard({ input, proc, isArmed: () => true, onCancel: () => order.push('guard') });

    input.emit('keypress', '\x03', { name: 'c', ctrl: true });
    expect(order).toEqual(['guard', 'clack']);
  });

  it('ignores Ctrl+C when not armed (no spinner running, e.g. a ctx.text prompt)', () => {
    const proc = fakeProcess();
    const input = fakeTtyInput();
    const onCancel = vi.fn();
    installKeyCancelGuard({ input, proc, isArmed: () => false, onCancel });

    input.emit('keypress', '\x03', { name: 'c', ctrl: true });
    proc.exitCode = 0;
    proc.emit('exit', 0);

    expect(onCancel).not.toHaveBeenCalled();
    expect(proc.exitCode).toBe(0);
  });

  it('ignores other keys', () => {
    const proc = fakeProcess();
    const input = fakeTtyInput();
    const onCancel = vi.fn();
    installKeyCancelGuard({ input, proc, isArmed: () => true, onCancel });
    input.emit('keypress', 'c', { name: 'c', ctrl: false });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('dispose removes both listeners', () => {
    const proc = fakeProcess();
    const input = fakeTtyInput();
    const dispose = installKeyCancelGuard({ input, proc, isArmed: () => true, onCancel: vi.fn() });
    dispose();
    expect(input.listenerCount('keypress')).toBe(0);
    expect(proc.listenerCount('exit')).toBe(0);
  });

  it('does nothing for a non-TTY input', () => {
    const proc = fakeProcess();
    const input = Object.assign(new EventEmitter(), { isTTY: false });
    installKeyCancelGuard({ input, proc, isArmed: () => true, onCancel: vi.fn() });
    expect(input.listenerCount('keypress')).toBe(0);
  });
});
