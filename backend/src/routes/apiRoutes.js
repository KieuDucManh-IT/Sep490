import express from 'express';
import shopRoutes from './shopRoutes.js';
import userRoutes from './userRoutes.js';
import adminRoutes from './adminRoutes.js';
import masterdataRoutes from './warehouse/masterdataRoutes.js';
import warehouseLocationRoutes from './warehouse/warehouseLocationRoutes.js';
import productRoutes from './warehouse/productRoutes.js';

import inboundReceiptRoutes from './warehouse/inboundReceiptRoutes.js';
import warehouseReportRoutes from './warehouse/warehouseReportRoutes.js';
import warehouseStocktakeRoutes from './warehouse/warehouseStocktakeRoutes.js';
import warehouseAdjustmentRoutes from './warehouse/warehouseAdjustmentRoutes.js';
import warehouseTransferRoutes from './warehouse/warehouseTransferRoutes.js';
import warehouseBranchReturnRoutes from './warehouse/warehouseBranchReturnRoutes.js';
import warehouseRelocationRoutes from './warehouse/warehouseRelocationRoutes.js';
import warehouseDiscrepancyRoutes from './warehouse/warehouseDiscrepancyRoutes.js';
import warehouseInsightRoutes from './warehouse/warehouseInsightRoutes.js';
import { maintenanceRouter as warehouseMaintenanceRoutes, disposalRouter as warehouseDisposalRoutes } from './warehouse/warehouseMaintenanceRoutes.js';
import orderRoutes from './orderRoutes.js';
import shipmentRoutes from './shipmentRoutes.js';
import shipperRoutes from './shipperRoutes.js';
import { authMiddleware } from '../middlewares/errorMiddleware.js';
import { trackPublicShipmentHandler } from '../controllers/shipping/shipmentController.js';

import rentalOrderRoutes from './rentalOrderRoutes.js';
import rentalRequestRoutes from './rentalRequestRoutes.js';
import rentalFulfillmentRoutes from './rental-fulfillment-routes.js';
import rentalReturnRoutes from './rentalReturnRoutes.js';
import rentalDisputeRoutes from './rentalDisputeRoutes.js';
import salesOrderRoutes from './salesOrderRoutes.js';
import cartRoutes from './cartRoutes.js';
const router = express.Router();

router.get('/health', (req, res) => {
  res.json({
    status: 'ONLINE',
    system: 'VESTORA Haute Couture & Rental Luxury Backend Service',
    timestamp: new Date().toISOString(),
    database: 'MongoDB Atlas Connected',
    paymentProvider: 'PayOS Payment Gateway Active',
  });
});

router.use('/products', productRoutes);
router.use('/shops', shopRoutes);
router.use('/users', userRoutes);
router.use('/admin', adminRoutes);
router.use('/warehouse/masterdata', masterdataRoutes);
router.use('/warehouse/locations', warehouseLocationRoutes);
router.use('/warehouse/inbound-receipts', inboundReceiptRoutes);
router.use('/warehouse/reports', warehouseReportRoutes);
router.use('/warehouse/stocktakes', warehouseStocktakeRoutes);
router.use('/warehouse/adjustments', warehouseAdjustmentRoutes);
router.use('/warehouse/transfers', warehouseTransferRoutes);
router.use('/warehouse/returns', warehouseBranchReturnRoutes);
router.use('/warehouse/relocations', warehouseRelocationRoutes);
router.use('/warehouse/discrepancies', warehouseDiscrepancyRoutes);
router.use('/warehouse/maintenance', warehouseMaintenanceRoutes);
router.use('/warehouse/disposals', warehouseDisposalRoutes);
// /warehouse/items/:id/history, /warehouse/capacity (TASK-014 G)
router.use('/warehouse', warehouseInsightRoutes);
router.use('/orders', orderRoutes);
router.use('/shipping', shipmentRoutes);
router.use('/shipper', shipperRoutes);
router.get('/public/shipping/track/:trackingCode', authMiddleware, trackPublicShipmentHandler);
router.use('/rental-orders', rentalOrderRoutes);
router.use('/rental-requests', rentalRequestRoutes);
router.use('/rental-fulfillment', rentalFulfillmentRoutes);
router.use('/rental-returns', rentalReturnRoutes);
router.use('/rental-disputes', rentalDisputeRoutes);
router.use('/sales-orders', salesOrderRoutes);
router.use('/cart', cartRoutes);
export default router;
