import { Router } from 'express';
import { authMiddleware } from "../middlewares/authMiddleware.js";
import { validate } from "../middlewares/validate.js";
import { postalCodeLookup } from "../controllers/pincode/postalCodeLookup.js";
import { postalCodeSchema } from "../utils/authValidator.js";
const router = Router();

router.use(authMiddleware);
router.post('/pincode-lookup', validate(postalCodeSchema), postalCodeLookup);

export default router;