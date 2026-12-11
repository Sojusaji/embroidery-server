import mongoose from 'mongoose';
import dotenv from 'dotenv';
import productModel from '../../models/Product.js';
import Order from '../../models/Order.js';
import AppError from '../../utils/appError.js';
import { razorpay } from '../../config/razorpayConfig.js'
import orderModel from '../../models/Order.js';
// Optional: Import your coupon model if applicable
// import Coupon from '../../models/Coupon';

dotenv.config();

const sendIdempotencyResponse = (res, existingOrder, message) => {
  return res.status(200).json({
    success: true,
    key: existingOrder.paymentMethod === 'razorpay' ? process.env.RAZORPAY_KEY_ID : undefined,
    orderId: existingOrder.paymentDetails?.razorpayOrderId || existingOrder._id,
    amount: existingOrder.paymentMethod === 'razorpay'
      ? Math.round(existingOrder.totalAmount * 100)
      : existingOrder.totalAmount,
    currency: 'INR',
    dbOrderId: existingOrder._id,
    message,
  });
};

export const createOrder = async (req, res, next) => {
  const userId = req?.user?.id;
  const customerEmail = req?.user?.gmail;

  if (!userId) {
    return next(new AppError("Authentication required", 401));
  }

  let session = null;

  try {
    const { items, paymentMethod, deliveryAddress, billingAddress, couponCode, idempotencyKey } = req.body;


    // Aggregate duplicate productIds & validate quantities upfront
    const aggregatedMap = new Map();
    for (const item of items) {
      if (!item.productId || !Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new AppError("Each item must have a valid productId and positive integer quantity", 400);
      }
      aggregatedMap.set(item.productId.toString(), (aggregatedMap.get(item.productId.toString()) || 0) + item.quantity);
    }
    const normalizedItems = Array.from(aggregatedMap, ([productId, quantity]) => ({ productId, quantity }));

    // Scope idempotency check to userId
    if (idempotencyKey) {
      const existingOrder = await Order.findOne({
        userId,
        idempotencyKey,
        paymentStatus: { $ne: 'failed' }
      }).lean();
      if (existingOrder) {
        if (existingOrder.paymentMethod === 'razorpay' && !existingOrder.paymentDetails?.razorpayOrderId) {
          throw new AppError("Order initialization in progress. Please retry shortly.", 409);
        }
        return sendIdempotencyResponse(res, existingOrder, 'Retrieved from previous request (Idempotent)');
      }
    }

    session = await mongoose.startSession();
    let createdOrder;
    let totalAmountInPaise = 0;
    let enrichedItems = [];

    await session.withTransaction(async () => {
      const productIds = normalizedItems.map((i) => i.productId);
      const products = await productModel.find({ _id: { $in: productIds } }).session(session);
      const productMap = new Map(products.map((p) => [p._id.toString(), p]));

      totalAmountInPaise = 0;
      enrichedItems = [];

      for (const item of normalizedItems) {
        const product = productMap.get(item.productId);
        if (!product) {
          throw new AppError(`Product ${item.productId} not found`, 404);
        }
        if (product.totalStock < item.quantity) {
          throw new AppError(`Insufficient stock for ${product.name}`, 400);
        }

        const productPriceInPaise = Math.round(product.price * 100);
        const lineTotalInPaise = productPriceInPaise * item.quantity;
        totalAmountInPaise += lineTotalInPaise;

        enrichedItems.push({
          productId: product._id,
          quantity: item.quantity,
          price: product.price,
          name: product.name,
          image: product.image,
          lineTotal: lineTotalInPaise / 100,
        });

        const updatedProduct = await productModel.findOneAndUpdate(
          { _id: product._id, totalStock: { $gte: item.quantity } },
          { $inc: { totalStock: -item.quantity, totalOrder: 1 } },
          { session, new: true }
        );

        if (!updatedProduct) {
          throw new AppError(`Stock changed concurrently for ${product.name}. Please try again.`, 400);
        }
      }

      let finalAmountInPaise = totalAmountInPaise;
      if (couponCode) {
        // Validate coupon inside session
      }

      if (paymentMethod === 'razorpay' && finalAmountInPaise < 100) {
        throw new AppError("Minimum order amount for online payment is ₹1.00", 400);
      }

      const orderDocs = await Order.create(
        [
          {
            userId,
            customerEmail,
            deliveryAddress,
            billingAddress,
            items: enrichedItems,
            totalAmount: finalAmountInPaise / 100,
            paymentMethod,
            couponCode,
            idempotencyKey: idempotencyKey || undefined,
            paymentStatus: 'pending', // Keep COD as 'pending' until delivered too
            orderStatus: paymentMethod === 'cod' ? 'confirmed' : 'pending_payment',
          },
        ],
        { session }
      );

      createdOrder = orderDocs[0];
    });

    // External Razorpay API Call outside DB transaction
    if (paymentMethod === 'razorpay') {
      let razorpayOrder;
      try {
        razorpayOrder = await razorpay.orders.create({
          amount: Math.round(createdOrder.totalAmount * 100),
          currency: 'INR',
          receipt: `receipt_${createdOrder._id}`.slice(0, 40),
          notes: {
            userId: userId.toString(),
            dbOrderId: createdOrder._id.toString(),
          },
        });
      } catch (razorpayError) {
        const rollbackSession = await mongoose.startSession();
        try {
          await rollbackSession.withTransaction(async () => {
            for (const item of enrichedItems) {
              await productModel.findByIdAndUpdate(
                item.productId,
                { $inc: { totalStock: item.quantity, totalOrder: -1 } },
                { session: rollbackSession }
              );
            }
            await Order.findByIdAndUpdate(
              createdOrder._id,
              {
                $set: {
                  paymentStatus: 'failed',
                  orderStatus: 'failed'
                },
                $unset:{
                 idempotencyKey: 1,
                }
              },
              { session: rollbackSession }
            );
          });
        } catch (rollbackError) {
          console.error("CRITICAL: Rollback failed after Razorpay error:", rollbackError);
        } finally {
          rollbackSession.endSession();
        }

        throw new AppError("Payment gateway initialization failed. Please try again.", 502);
      }

      await Order.findByIdAndUpdate(createdOrder._id, {
        $set: { 'paymentDetails.razorpayOrderId': razorpayOrder.id },
      });

      return res.status(200).json({
        success: true,
        key: process.env.RAZORPAY_KEY_ID,
        orderId: razorpayOrder.id,
        amount: razorpayOrder.amount,
        currency: razorpayOrder.currency,
        dbOrderId: createdOrder._id,
      });
    }

    return res.status(200).json({
      success: true,
      orderId: createdOrder._id,
      amount: createdOrder.totalAmount,
      currency: 'INR',
      dbOrderId: createdOrder._id,
    });
  } catch (error) {
    if (error.code === 11000 && req.body.idempotencyKey) {
      const existingOrder = await Order.findOne({
        userId,
        idempotencyKey: req.body.idempotencyKey,
        paymentStatus: { $ne: 'failed' }
      }).lean();

      if (existingOrder) {
        if (existingOrder.paymentMethod === 'razorpay' && !existingOrder.paymentDetails?.razorpayOrderId) {
          return next(new AppError("Order initialization in progress. Please retry shortly.", 409));
        }
        return sendIdempotencyResponse(res, existingOrder, 'Retrieved via concurrent idempotency resolution');
      }
    }
    next(error);
  } finally {
    if (session) {
      session.endSession();
    }
  }
};
// @desc    Get all orders (Admin)
// @route   GET /api/orders
// @access  Private/Admin
export const getOrders = async (req, res) => {
  try {
    const orders = await orderModel
      .find({}, 'items totalAmount userId orderStatus paymentStatus createdAt')
      .sort({ createdAt: -1 });
    if (!orders) {
      return next(AppError('Sorry, We can not fetch orders. try again later', 400));
    }
    return res.status(200).json({
      status: true,
      orders
    });
  } catch (error) {
    next(error);
  }
};

