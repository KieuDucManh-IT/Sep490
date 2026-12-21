import { WalletTransaction } from "../models/finance/WalletTransaction.js";

import {
  syncTopup,
  syncWithdrawal,
  expireQueuedWithdrawals,
} from "../services/walletService.js";

const ACTIVE = [
  "pending",
  "queued",
  "submitting",
  "processing",
  "review",
];

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * Tính khoảng giãn cách (ms) cho lần đối soát nền tiếp theo để tránh lặp vô hạn làm cạn quota proxy.
 * Trả về `null` nếu giao dịch `review` đã quá 24 giờ (ngừng poll tự động, vẫn cho phép user sync thủ công).
 */
export function nextReconcileDelayMs(transaction, result, now = Date.now()) {
  const effective = result || transaction;
  const status = effective?.status;

  if (status === "queued" || status === "submitting") {
    return 30 * 1000;
  }

  const anchor = effective?.submittedAt || effective?.createdAt || transaction?.createdAt;
  const anchorMs = anchor ? new Date(anchor).getTime() : now;
  const ageMs = Number.isFinite(anchorMs) ? Math.max(0, now - anchorMs) : 0;

  // Giao dịch review hoặc lỗi tra cứu (!result): giãn dần theo tuổi giao dịch.
  if (!result || status === "review") {
    if (ageMs < 5 * MINUTE_MS) return MINUTE_MS;
    if (ageMs < 30 * MINUTE_MS) return 5 * MINUTE_MS;
    if (ageMs < 2 * HOUR_MS) return 15 * MINUTE_MS;
    if (ageMs < 24 * HOUR_MS) return HOUR_MS;
    return null;
  }

  // Giao dịch pending / processing bình thường: ưu tiên 30s đầu, sau 10 phút giãn dần.
  if (ageMs < 10 * MINUTE_MS) return 30 * 1000;
  if (ageMs < HOUR_MS) return 5 * MINUTE_MS;
  if (ageMs < 24 * HOUR_MS) return 15 * MINUTE_MS;
  return HOUR_MS;
}

/**
 * Khởi chạy cặp tác vụ nền đối soát giao dịch ví với payOS và giải phóng lệnh rút tiền quá hạn
 */
export function startWalletReconcileJob() {
  let running = false;
  let expiring = false;

  /**
   * Chạy tác vụ giải phóng tiền tạm giữ cho các lệnh rút tiền xếp hàng bị quá hạn
   */
  async function expire() {
    if (expiring) return;
    expiring = true;

    try {
      await expireQueuedWithdrawals();
    } catch {
      if (process.env.DEBUG_WALLET) {
        console.error("Chưa chạy được tác vụ giải phóng tiền quá hạn");
      }
    } finally {
      expiring = false;
    }
  }

  /**
   * Nhận tối đa 5 giao dịch ví đến hạn để đồng bộ payOS và cập nhật lịch đối soát tiếp theo
   */
  async function worker() {
    for (let i = 0; i < 5; i += 1) {
      const lease = new Date(Date.now() + 60000);

      const transaction = await WalletTransaction.findOneAndUpdate(
        {
          transactionType: { $in: ["top_up", "withdraw"] },
          status: { $in: ACTIVE },
          nextCheckAt: { $ne: null, $lte: new Date() },
        },
        {
          $set: {
            nextCheckAt: lease,
          },
        },
        {
          returnDocument: "after",
          sort: { nextCheckAt: 1 },
        }
      );

      if (!transaction) return;

      let result;

      try {
        result = transaction.transactionType === "top_up"
          ? await syncTopup(transaction._id)
          : await syncWithdrawal(transaction._id);
      } catch {
        if (process.env.DEBUG_WALLET) {
          console.warn(
            "Chưa đối soát được giao dịch:",
            String(transaction._id)
          );
        }
      } finally {
        const delay = nextReconcileDelayMs(transaction, result);
        const nextCheckAt = delay === null ? null : new Date(Date.now() + delay);

        await WalletTransaction.updateOne(
          {
            _id: transaction._id,
            nextCheckAt: lease,
            status: { $in: ACTIVE },
          },
          {
            $set: {
              nextCheckAt,
            },
          }
        );
      }
    }
  }

  /**
   * Đánh dấu hết hạn các lệnh rút tiền quá hạn OTP và chạy song song hai luồng đối soát payOS
   */
  async function run() {
    if (running) return;
    running = true;

    try {
      await WalletTransaction.updateMany(
        {
          transactionType: "withdraw",
          status: "otp_pending",
          otpExpiresAt: { $lte: new Date() },
        },
        {
          $set: { status: "expired" },
          $unset: { otpHash: 1 },
        }
      );

      // Tối đa hai tiến trình gọi payOS đồng thời.
      const results = await Promise.allSettled([
        worker(),
        worker(),
      ]);

      if (results.some((item) => item.status === "rejected") && process.env.DEBUG_WALLET) {
        console.error("Một tiến trình đối soát Ví gặp lỗi database");
      }
    } catch {
      if (process.env.DEBUG_WALLET) {
        console.error("Tác vụ đối soát Ví gặp lỗi");
      }
    } finally {
      running = false;
    }
  }

  const timer = setInterval(run, 3000);

  // Chạy riêng, không phải chờ lời gọi payOS.
  const expiryTimer = setInterval(expire, 1000);

  timer.unref();
  expiryTimer.unref();

  void run();
  void expire();

  return () => {
    clearInterval(timer);
    clearInterval(expiryTimer);
  };
}