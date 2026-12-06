// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { maintenanceService } from './maintenanceService';

function createResponse(data: object) {
  return {
    ok: true,
    json: async () => ({ data }),
  } as Response;
}

describe('MaintenanceService.updateConfig', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('serializes overlapping updates and merges each update with the latest saved config', async () => {
    let resolveFirstRequest!: (response: Response) => void;
    const firstRequest = new Promise<Response>((resolve) => {
      resolveFirstRequest = resolve;
    });
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => firstRequest)
      .mockImplementationOnce((_url: string, init: RequestInit) => {
        const payload = JSON.parse(String(init.body));
        return Promise.resolve(createResponse({ ...payload, isActive: true }));
      });
    const localStorage = { getItem: vi.fn(() => null), setItem: vi.fn() };

    vi.stubGlobal('window', { localStorage, dispatchEvent: vi.fn() });
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('CustomEvent', class {});
    vi.stubGlobal('fetch', fetchMock);

    const saveSettings = maintenanceService.updateConfig({ reason: 'Đã lưu cài đặt' });
    const activateMaintenance = maintenanceService.updateConfig({
      isActive: true,
      mode: 'IMMEDIATE',
    });

    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFirstRequest(createResponse({
      isActive: false,
      reason: 'Đã lưu cài đặt',
    }));
    await saveSettings;
    await activateMaintenance;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const activationPayload = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(activationPayload).toMatchObject({
      isActive: true,
      mode: 'IMMEDIATE',
      reason: 'Đã lưu cài đặt',
    });
  });
});
