import { Router } from "express";
import { userRouteProtector, require_sales_permission } from "../../middlewares/userRouteProtector.js";
import { createItinerary, getItinerary, getPricingPreset, listItineraries, saveItinerary, savePricingPreset } from "../../controllers/sales/itineraryController.js";

const router = Router();

router.use(userRouteProtector);
router.get("/", require_sales_permission("read"), listItineraries);
router.post("/", require_sales_permission("create"), createItinerary);
router.get("/pricing-preset", require_sales_permission("read"), getPricingPreset);
router.put("/pricing-preset", require_sales_permission("update"), savePricingPreset);
router.get("/:id", require_sales_permission("read"), getItinerary);
router.put("/:id", require_sales_permission("update"), saveItinerary);

export default router;
