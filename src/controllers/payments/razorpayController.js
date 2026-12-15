import AppError from '../../utils/appError.js';
import {
  fetchVerifiedRazorpayPayment,
  markOrderAsPaid,
  markOrderPaymentFailed,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from '../../scripts/razorpayService.js';

export const verifyRazorpayPayment = async (req, res, next) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, dbOrderId } = req.body;

    const isSignatureValid = verifyCheckoutSignature({
      orderId: razorpay_order_id.trim(),
      paymentId: razorpay_payment_id.trim(),
      signature: razorpay_signature.trim(),
      keySecret: process.env.RAZORPAY_KEY_SECRET,
    });

    if (!isSignatureValid) {
      return next(new AppError('Invalid payment signature', 400));
    }

    // Fetch authoritative payment state from Razorpay to verify status, order_id, and amount
    const payment = await fetchVerifiedRazorpayPayment(razorpay_payment_id.trim());

    if (payment.order_id !== razorpay_order_id.trim()) {
      return next(new AppError('Payment does not belong to the specified order', 400));
    }

    if (payment.status !== 'captured') {
      return next(
        new AppError(`Payment is not captured yet (current status: ${payment.status})`, 400)
      );
    }

    const result = await markOrderAsPaid({
      razorpayOrderId: razorpay_order_id.trim(),
      razorpayPaymentId: razorpay_payment_id.trim(),
      amountPaidInPaise: payment.amount,
      currency: payment.currency,
      razorpaySignature: razorpay_signature.trim(),
      dbOrderId,
      userId: req.user?._id, // Ensures users can only verify their own orders when route is protected
    });

    if (result.status === 'not_found') {
      return next(new AppError('Order not found for payment verification', 404));
    }

    if (result.status === 'amount_mismatch' || result.status === 'currency_mismatch') {
      console.error('[Security Alert] Payment mismatch on /verify:', {
        razorpay_order_id,
        razorpay_payment_id,
        details: result.details,
      });
      return next(new AppError('Payment amount or currency mismatch detected', 400));
    }

    if (result.status === 'invalid_state') {
      return next(
        new AppError(
          `Order cannot be confirmed in its current state (${result.details?.orderStatus})`,
          409
        )
      );
    }

    return res.status(200).json({
      success: true,
      message:
        result.status === 'already_paid'
          ? 'Payment already verified'
          : 'Payment verified successfully',
      orderId: result.order._id,
      orderStatus: result.order.orderStatus,
      paymentStatus: result.order.paymentStatus,
    });
  } catch (error) {
    return next(error);
  }
};





export const handleRazorpayWebhook = async (req, res, next) => {
  try {
    const signature = req.headers['x-razorpay-signature'];
    const rawBody = req.body;

    const isValid = verifyWebhookSignature({
      rawBody,
      signature,
      webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET,
    });

    if (!isValid) {
      return res.status(400).json({ success: false, message: 'Invalid webhook signature' });
    }

    let eventPayload;
    try {
      eventPayload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return res.status(400).json({ success: false, message: 'Malformed JSON webhook payload' });
    }

    const eventType = eventPayload.event;

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const paymentEntity = eventPayload.payload?.payment?.entity;
      const orderEntity = eventPayload.payload?.order?.entity;

      const razorpayOrderId = paymentEntity?.order_id || orderEntity?.id;
      const razorpayPaymentId = paymentEntity?.id;
      const amountPaidInPaise = paymentEntity?.amount;
      const currency = paymentEntity?.currency || 'INR';

      if (
        razorpayOrderId &&
        razorpayPaymentId &&
        paymentEntity?.status === 'captured' &&
        Number.isInteger(amountPaidInPaise)
      ) {
        const result = await markOrderAsPaid({
          razorpayOrderId,
          razorpayPaymentId,
          amountPaidInPaise,
          currency,
        });

        if (result.status === 'amount_mismatch' || result.status === 'currency_mismatch') {
          console.error('[Security Alert] Webhook payment mismatch:', {
            razorpayOrderId,
            razorpayPaymentId,
            details: result.details,
          });
        }
      }
    } else if (eventType === 'payment.failed') {
      const paymentEntity = eventPayload.payload?.payment?.entity;
      await markOrderPaymentFailed({
        razorpayOrderId: paymentEntity?.order_id,
        razorpayPaymentId: paymentEntity?.id,
        reason: paymentEntity?.error_description || paymentEntity?.error_reason,
      });
    }

    // Always return 200 promptly for verified webhooks so Razorpay stops retrying
    return res.status(200).json({ received: true });
  } catch (error) {
    return next(error);
  }
};