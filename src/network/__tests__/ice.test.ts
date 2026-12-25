// CHANGED
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { iceStatus, watchIce } from '../ice';

class Connection extends EventTarget {
  iceConnectionState = 'new';
  iceGatheringState = 'gathering';
  connectionState = 'new';
  signalingState = 'stable';
  restartIce = vi.fn();
  get pc() { return this as unknown as RTCPeerConnection; }
  change(state: string) {
    this.iceConnectionState = state;
    this.dispatchEvent(new Event('iceconnectionstatechange'));
  }
}

describe('ICE recovery', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('tracks gathering and checking, cancels on recovery and detaches on leave', () => {
    const c = new Connection();
    const stop = watchIce(c.pc, vi.fn(), vi.fn());
    expect(iceStatus(c.pc)).toBe('gathering');
    c.change('checking');
    expect(iceStatus(c.pc)).toBe('checking');
    c.change('disconnected');
    vi.advanceTimersByTime(1499);
    c.change('connected');
    expect(iceStatus(c.pc)).toBe('connected');
    expect(vi.getTimerCount()).toBe(0);
    c.connectionState = 'failed';
    c.dispatchEvent(new Event('connectionstatechange'));
    expect(iceStatus(c.pc)).toBe('failed');
    expect(vi.getTimerCount()).toBe(1);
    stop();
    c.change('failed');
    expect(vi.getTimerCount()).toBe(0);
    expect(c.restartIce).not.toHaveBeenCalled();
  });

  it('backs off twice, then expires once despite duplicate events', () => {
    const c = new Connection();
    const offer = vi.fn();
    const expire = vi.fn();
    const stop = watchIce(c.pc, offer, expire);
    c.change('disconnected');
    c.change('failed');
    vi.advanceTimersByTime(1500);
    expect(c.restartIce).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3999);
    expect(offer).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(8001);
    expect(c.restartIce).toHaveBeenCalledTimes(2);
    expect(offer).toHaveBeenCalledTimes(2);
    expect(expire).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });
});
