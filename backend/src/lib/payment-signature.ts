import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

export type PaymentSignatureResult = 'valid' | 'invalid' | 'expired';

export function createPaymentSignature(
  body: Buffer,
  timestamp: string,
  secret: string,
): string {
  const digest = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest('hex');
  return `t=${timestamp},v1=${digest}`;
}

export function verifyPaymentSignature(
  body: Buffer,
  signatureHeader: string | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): PaymentSignatureResult {
  const signatureMatch = signatureHeader?.match(/^t=(\d+),v1=([a-f\d]{64})$/i);
  const timestampText = signatureMatch?.[1];
  const signatureHex = signatureMatch?.[2];
  if (!timestampText || !signatureHex) return 'invalid';

  const timestamp = Number(timestampText);
  if (
    !Number.isSafeInteger(timestamp) ||
    Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_SECONDS
  ) {
    return 'expired';
  }

  const expectedSignature = createHmac('sha256', secret)
    .update(`${timestampText}.`)
    .update(body)
    .digest();
  const receivedSignature = Buffer.from(signatureHex, 'hex');
  return timingSafeEqual(expectedSignature, receivedSignature) ? 'valid' : 'invalid';
}
