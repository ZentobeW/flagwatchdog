import { evaluateFlagsForUser } from './flagsmith.js';
import { recordTelemetryEvent, type TelemetryEvent } from './telemetry.js';

export interface CheckoutPayload {
  userId?: string;
  cartTotal?: number;
  promoCode?: string;
}

export interface CheckoutResult {
  status: number;
  orderId?: string;
  chargedAmount?: number;
  error?: string;
  stack?: string;
  flags: Record<string, { enabled: boolean; value: string | number | boolean | null }>;
  latencyMs: number;
}

/**
 * Simulated production Checkout service whose execution branches are controlled
 * directly by live Flagsmith feature flags.
 *
 * When `dynamic_pricing_v2` is enabled, a realistic pricing bug triggers on carts
 * without an explicit `promoCode` (simulating a bad rollout reaching production).
 */
export async function executeCheckout(payload: CheckoutPayload): Promise<CheckoutResult> {
  const started = performance.now();
  const userId = payload.userId || `user_${Math.floor(Math.random() * 5000)}`;
  const cartTotal = typeof payload.cartTotal === 'number' ? payload.cartTotal : 129.0;
  const flags = await evaluateFlagsForUser(userId);

  // Simulate realistic network/compute work
  const baseLatency = flags.ai_fraud_check?.enabled ? 48 : 22;
  const jitter = Math.floor(Math.random() * 30);
  await new Promise((r) => setTimeout(r, baseLatency + jitter));

  let status = 200;
  let errorMsg: string | undefined;
  let stackTrace: string | undefined;
  let chargedAmount = cartTotal;

  try {
    if (flags.dynamic_pricing_v2?.enabled) {
      // Realistic regression: v2 pricing engine assumes promo tier metadata is always present
      // and throws a TypeError for ~85% of regular checkout requests.
      const hasPromo = Boolean(payload.promoCode);
      if (!hasPromo && Math.random() < 0.85) {
        const err = new TypeError(
          `Cannot read properties of undefined (reading 'discountMultiplier') at DynamicPricingEngine.applyV2 (checkoutApp.ts:47:19) [flag=dynamic_pricing_v2]`
        );
        throw err;
      }
      chargedAmount = Number((cartTotal * 0.92).toFixed(2));
    }

    if (flags.express_checkout?.enabled) {
      chargedAmount = Number((chargedAmount + 4.99).toFixed(2));
    }
  } catch (err) {
    status = 500;
    errorMsg = err instanceof Error ? err.message : 'Checkout execution failed';
    stackTrace = err instanceof Error ? err.stack : undefined;
  }

  const latencyMs = Math.round(performance.now() - started);

  const event: TelemetryEvent = {
    id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    route: 'POST /api/checkout',
    userId,
    status,
    latencyMs,
    flags: Object.fromEntries(Object.entries(flags).map(([k, v]) => [k, v.enabled])),
    error: errorMsg,
    stack: stackTrace,
  };
  recordTelemetryEvent(event);

  if (status >= 500) {
    return {
      status,
      error: errorMsg,
      stack: stackTrace,
      flags,
      latencyMs,
    };
  }

  return {
    status: 200,
    orderId: `ORD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    chargedAmount,
    flags,
    latencyMs,
  };
}
