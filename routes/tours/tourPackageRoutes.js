import { Router } from "express";
import { addTemplateService } from "../../controllers/sales/itineraryController.js";
import {
  createTourPackage,
  getAllTourPackages,
  getTourPackageById,
  updateTourPackage,
  deleteTourPackage,
} from "../../controllers/tours/tourPackageController.js";
import { require_catalog_read, require_catalog_write, require_permission, userRouteProtector } from "../../middlewares/userRouteProtector.js";

const router = Router();

router.post("/", userRouteProtector, require_catalog_write, require_permission("booking", "create"), createTourPackage);
router.get("/", userRouteProtector, require_catalog_read, getAllTourPackages);
router.get("/:id", userRouteProtector, require_catalog_read, getTourPackageById);
router.put("/:id", userRouteProtector, require_catalog_write, require_permission("booking", "update"), updateTourPackage);
router.delete("/:id", userRouteProtector, require_catalog_write, require_permission("booking", "delete"), deleteTourPackage);

router.post("/:id/days/:dayId/services", userRouteProtector, require_catalog_write, require_permission("booking", "update"), addTemplateService);

export default router;
