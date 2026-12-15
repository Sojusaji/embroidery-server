import { Router } from "express";
import { validate } from "../middlewares/validate.js";
import {
  verifyRazorpayPayment,
} from '../controllers/payments/razorpayController.js';
import { verifyRazorpayPaymentSchema } from "../utils/authValidator.js";
import { authMiddleware } from '../middlewares/authMiddleware.js';

const router = Router();


router.use(authMiddleware)

router.post('/verify', validate(verifyRazorpayPaymentSchema), verifyRazorpayPayment);

export default router;