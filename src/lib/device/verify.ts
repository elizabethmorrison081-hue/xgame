import { readStoredDeviceIds, storeDeviceId } from './device-id';
import { collectDeviceComponents } from './fingerprint';

export type DevicePayload = { components: Awaited<ReturnType<typeof collectDeviceComponents>>; deviceIds: string[] };

export async function collectDevicePayload(): Promise<DevicePayload> {
  const [components, deviceIds] = await Promise.all([collectDeviceComponents(), readStoredDeviceIds()]);
  return { components, deviceIds };
}

export type DeviceCheck = { ok: true } | { ok: false; reason: string };

/**
 * Runs the server's device check for the current login session. Until it passes, the
 * session can't move money. Safe to call more than once.
 */
export async function verifyDevice(): Promise<DeviceCheck> {
  try {
    const payload = await collectDevicePayload();
    const res = await fetch('/api/auth/device', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean; reason?: string; deviceId?: string };
    if (res.ok && body.ok) {
      if (body.deviceId) await storeDeviceId(body.deviceId);
      return { ok: true };
    }
    return { ok: false, reason: body.reason ?? 'device_check_failed' };
  } catch {
    return { ok: false, reason: 'network_error' };
  }
}

let inFlight: Promise<DeviceCheck> | null = null;

/** verifyDevice(), shared between callers that need it at the same time. */
export function verifyDeviceOnce() {
  inFlight ??= verifyDevice().finally(() => {
    inFlight = null;
  });
  return inFlight;
}
