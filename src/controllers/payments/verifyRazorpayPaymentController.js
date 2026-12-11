import crypto from 'node:crypto';
import Order from '../models/order.model.js';

export const verifyRazorpayPayment = async (req, res, next) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, dbOrderId } = req.body;

    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return next(new AppError('Missing Razorpay payment verification fields', 400));
    }

    const body = `${razorpay_order_id}|${razorpay_payment_id}`;
    const expectedSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(body)
      .digest('hex');

    const expectedBuf = Buffer.from(expectedSignature, 'utf8');
    const actualBuf = Buffer.from(razorpay_signature, 'utf8');

    const isValid =
      expectedBuf.length === actualBuf.length &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);

    if (!isValid) {
      return next(new AppError('Invalid payment signature', 400));
    }

    const query = dbOrderId
      ? { _id: dbOrderId, 'paymentDetails.razorpayOrderId': razorpay_order_id }
      : { 'paymentDetails.razorpayOrderId': razorpay_order_id };

    const updatedOrder = await Order.findOneAndUpdate(
      query,
      {
        $set: {
          paymentStatus: 'completed',
          orderStatus: 'confirmed',
          paidAt: new Date(),
          'paymentDetails.razorpayPaymentId': razorpay_payment_id,
          'paymentDetails.razorpaySignature': razorpay_signature,
        },
      },
      { new: true }
    );

    if (!updatedOrder) {
      return next(new AppError('Order not found for payment verification', 404));
    }

    return res.status(200).json({
      success: true,
      message: 'Payment verified successfully',
      orderId: updatedOrder._id,
      orderStatus: updatedOrder.orderStatus,
      paymentStatus: updatedOrder.paymentStatus,
    });
  } catch (error) {
    next(error);
  }
};