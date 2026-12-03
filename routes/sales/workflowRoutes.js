import { Router } from "express";
import { require_permission, require_sales_permission, userRouteProtector } from "../../middlewares/userRouteProtector.js";
import { attachQuote, createQuery, handoffs, listClients, listQueries, queryDetail, quotePreview, salesDashboard, salesUsers, updateQuery, updateQuote } from "../../controllers/sales/workflowController.js";

const router = Router();
router.use(userRouteProtector);
router.get("/clients", require_sales_permission("read"), listClients);
router.get("/users", require_sales_permission("read"), salesUsers);
router.get("/dashboard", require_sales_permission("read"), salesDashboard);
router.get("/queries", require_sales_permission("read"), listQueries);
router.post("/queries", require_sales_permission("create"), createQuery);
router.get("/queries/:id", require_sales_permission("read"), queryDetail);
router.patch("/queries/:id", require_sales_permission("update"), updateQuery);
router.post("/queries/:id/quotations", require_sales_permission("create"), attachQuote);
router.get("/quotations/:id", require_sales_permission("read"), quotePreview);
router.patch("/quotations/:id", require_sales_permission("update"), updateQuote);
router.get("/handoffs", require_permission("booking", "read"), handoffs);

export default router;
