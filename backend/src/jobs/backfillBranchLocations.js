import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { Shop } from '../models/shop/Shop.js';
import { InventoryLocation } from '../models/warehouse/location/InventoryLocation.js';
import { runBranchLocationBackfill } from '../services/shop/branchLocationBackfill.js';
import { clearStoreLocationCache } from '../services/warehouse/productStockStatusService.js';

/**
 * [UC-13] Script chạy tay tạo bù InventoryLocation (type: 'store') cho các chi nhánh cũ chưa có kho liên kết.
 * - Xem trước (mặc định): node src/jobs/backfillBranchLocations.js
 * - Thực thi ghi DB:      node src/jobs/backfillBranchLocations.js --apply
 */
export async function executeBackfillCli(argv = process.argv.slice(2)) {
  const apply = argv.includes('--apply');
  const dryRun = !apply;

  await connectDB();
  try {
    const result = await runBranchLocationBackfill({
      ShopModel: Shop,
      LocationModel: InventoryLocation,
      dryRun,
      clearCache: clearStoreLocationCache,
    });

    console.log(
      JSON.stringify(
        {
          mode: dryRun ? 'DRY_RUN' : 'APPLY',
          totalShops: result.totalShops,
          missingCount: result.missingCount,
          createdCount: result.createdCount,
          skippedCount: result.skippedCount,
          ...(dryRun
            ? {
                candidates: result.candidates.map((c) => ({
                  shopId: c.shopId,
                  code: c.code,
                  name: c.name,
                  status: c.status,
                })),
              }
            : { createdIds: result.createdIds }),
        },
        null,
        2
      )
    );
    return result;
  } finally {
    await mongoose.disconnect();
  }
}

const isEntryPoint =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntryPoint) {
  executeBackfillCli().catch((err) => {
    console.error('[backfillBranchLocations] Lỗi thực thi:', err.message);
    process.exitCode = 1;
  });
}

