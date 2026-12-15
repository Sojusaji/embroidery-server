import crypto from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import { razorpay } from '../config/razorpayConfig.js';
import { sendPaymentSuccessfullEmail } from '../scripts/emailService.js'; // Your Nodemailer service

const EXPECTED_CURRENCY = 'INR';
const PAYABLE_PAYMENT_STATUSES = ['pending', 'failed'];

function timingSafeHexMatch(expectedHex, actualValue) {
  if (typeof actualValue !== 'string' || actualValue.length === 0) {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const actualBuf = Buffer.from(actualValue, 'utf8');

  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function verifyCheckoutSignature({ orderId, paymentId, signature, keySecret }) {
  if (!keySecret) {
    throw new Error('RAZORPAY_KEY_SECRET is not configured');
  }

  if (
    typeof orderId !== 'string' || !orderId.trim() ||
    typeof paymentId !== 'string' || !paymentId.trim() ||
    typeof signature !== 'string' || !signature.trim()
  ) {
    return false;
  }

  const payload = `${orderId}|${paymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', keySecret)
    .update(payload)
    .digest('hex');

  return timingSafeHexMatch(expectedSignature, signature);
}

export function verifyWebhookSignature({ rawBody, signature, webhookSecret }) {
  if (!webhookSecret) {
    throw new Error('RAZORPAY_WEBHOOK_SECRET is not configured');
  }

  if (!Buffer.isBuffer(rawBody)) {
    throw new Error('rawBody must be a Buffer; ensure express.raw runs before express.json');
  }

  if (typeof signature !== 'string' || !signature.trim()) {
    return false;
  }

  const expectedSignature = crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

  return timingSafeHexMatch(expectedSignature, signature);
}

/**
 * Fetches authoritative payment details directly from Razorpay's API
 * so client-side checkout verification never relies solely on request body fields.
 */
export async function fetchVerifiedRazorpayPayment(razorpayPaymentId) {
  const payment = await razorpay.payments.fetch(razorpayPaymentId);
  return payment;
}

/**
 * Atomically and idempotently marks an order as paid and triggers confirmation email once.
 */
export async function markOrderAsPaid({
  razorpayOrderId,
  razorpayPaymentId,
  amountPaidInPaise,
  currency = EXPECTED_CURRENCY,
  razorpaySignature,
  dbOrderId,
  userId,
}) {
  if (!razorpayOrderId || !razorpayPaymentId) {
    throw new Error('razorpayOrderId and razorpayPaymentId are required');
  }

  if (!Number.isInteger(amountPaidInPaise) || amountPaidInPaise <= 0) {
    throw new Error(`Invalid amountPaidInPaise: ${amountPaidInPaise}`);
  }

  const baseFilter = { 'paymentDetails.razorpayOrderId': razorpayOrderId };

  if (dbOrderId) {
    if (!mongoose.isValidObjectId(dbOrderId)) {
      return { status: 'not_found', order: null };
    }
    baseFilter._id = dbOrderId;
  }

  if (userId) {
    baseFilter.userId = userId; 
  }

  const existingOrder = await Order.findOne(baseFilter);
  if (!existingOrder) {
    return { status: 'not_found', order: null };
  }

  if (existingOrder.paymentStatus === 'completed') {
    return { status: 'already_paid', order: existingOrder };
  }

  if (
    !PAYABLE_PAYMENT_STATUSES.includes(existingOrder.paymentStatus) ||
    existingOrder.orderStatus === 'cancelled'
  ) {
    return {
      status: 'invalid_state',
      order: existingOrder,
      details: {
        paymentStatus: existingOrder.paymentStatus,
        orderStatus: existingOrder.orderStatus,
      },
    };
  }

  if (currency !== EXPECTED_CURRENCY) {
    return {
      status: 'currency_mismatch',
      order: existingOrder,
      details: { expected: EXPECTED_CURRENCY, received: currency },
    };
  }

  const expectedAmountInPaise =
    typeof existingOrder.paymentDetails?.amountInPaise === 'number'
      ? existingOrder.paymentDetails.amountInPaise
      : Math.round((existingOrder.totalAmount + Number.EPSILON) * 100);

  if (amountPaidInPaise !== expectedAmountInPaise) {
    return {
      status: 'amount_mismatch',
      order: existingOrder,
      details: {
        expected: expectedAmountInPaise,
        received: amountPaidInPaise,
      },
    };
  }

  const updateFields = {
    paymentStatus: 'completed',
    orderStatus: 'confirmed',
    paidAt: new Date(),
    'paymentDetails.razorpayPaymentId': razorpayPaymentId,
  };

  if (razorpaySignature) {
    updateFields['paymentDetails.razorpaySignature'] = razorpaySignature;
  }

  const updatedOrder = await Order.findOneAndUpdate(
    {
      ...baseFilter,
      paymentStatus: { $in: PAYABLE_PAYMENT_STATUSES },
      orderStatus: { $ne: 'cancelled' },
    },
    { $set: updateFields },
    { returnDocument: 'after' }
  ).populate('userId', ' username email'); // Populate customer email if not stored directly on Order

  if (!updatedOrder) {
    const latestOrder = await Order.findOne(baseFilter);
    if (latestOrder?.paymentStatus === 'completed') {
      return { status: 'already_paid', order: latestOrder };
    }
    return { status: 'invalid_state', order: latestOrder };
  }

  // Trigger confirmation email ONLY for the single winner of the atomic transition.
  // Fire-and-forget with error catching + DB flag so SMTP latency never blocks HTTP/webhook response.
  dispatchOrderConfirmationEmail(updatedOrder).catch((err) => {
    console.error(`[Email] Failed to send confirmation for order ${updatedOrder._id}:`, err);
  });

  return { status: 'paid_now', order: updatedOrder };
}

/**
 * Records a failed payment attempt only if the order is still pending.
 */
export async function markOrderPaymentFailed({ razorpayOrderId, razorpayPaymentId, reason }) {
  if (!razorpayOrderId) return;

  await Order.updateOne(
    {
      'paymentDetails.razorpayOrderId': razorpayOrderId,
      paymentStatus: 'pending', // Never overwrite 'completed' or 'refunded'
    },
    {
      $set: {
        paymentStatus: 'failed',
        'paymentDetails.lastFailedPaymentId': razorpayPaymentId || null,
        'paymentDetails.failureReason': reason || 'Payment failed',
      },
    }
  );
}

/**
 * Sends confirmation email and records `confirmationEmailSentAt` for audit/retry safety.
 */
async function dispatchOrderConfirmationEmail(order) {
  if (order.confirmationEmailSentAt) return;

  const recipientEmail = order.customerEmail || order.user?.email;
  if (!recipientEmail) {
    console.warn(`[Email] No recipient email found for order ${order._id}`);
    return;
  }

  await sendPaymentSuccessfullEmail({
    targetEmail: recipientEmail,
    customerName: order.shippingAddress?.fullName || order.user?.name || 'Customer',
    orderId: order.orderNumber || order._id.toString().slice(-8).toUpperCase(),
    razorpayPaymentId: order.paymentDetails?.razorpayPaymentId,
    totalAmount: order.totalAmount,
    items: order.items || [],
  });

  await Order.updateOne(
    { _id: order._id, confirmationEmailSentAt: { $exists: false } },
    { $set: { confirmationEmailSentAt: new Date() } }
  );
}