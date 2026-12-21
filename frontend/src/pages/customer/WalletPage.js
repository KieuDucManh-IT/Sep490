import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Link } from "react-router-dom";
import Navbar from "../../components/Navbar";
import Footer from "../../components/Footer";
import {
  walletRequest,
  walletPost,
} from "../../services/walletApi";
import "../../styles/Wallet.css";

// Custom Wallet Notification Modal (thay thế react-bootstrap Modal)
function WalletNotificationModal({ show, isError, message, onClose }) {
  if (!show) return null;
  return (
    <div
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        background: 'rgba(0,0,0,0.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: '16px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: '#FFFFFF', borderRadius: '16px',
          padding: '28px 32px', maxWidth: '440px', width: '100%',
          boxShadow: '0 20px 60px rgba(0,0,0,0.18)',
          border: '1px solid #E5E0D8',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 style={{
          fontFamily: "'Newsreader', serif", fontSize: '18px',
          fontWeight: 600, margin: '0 0 12px 0',
          color: isError ? '#DC2626' : '#171717',
        }}>
          {isError ? 'Không thực hiện được thao tác' : 'Thông báo'}
        </h3>
        <p style={{
          fontSize: '14px', color: '#44403C', lineHeight: 1.6,
          whiteSpace: 'pre-line', margin: '0 0 24px 0',
        }}>
          {message}
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              background: '#171717', color: '#F8F7F4',
              border: 'none', borderRadius: '8px',
              padding: '10px 24px', fontSize: '14px',
              fontWeight: 600, cursor: 'pointer',
              transition: 'background 0.2s',
            }}
            onMouseEnter={(e) => { e.currentTarget.style.background = '#C5A880'; }}
            onMouseLeave={(e) => { e.currentTarget.style.background = '#171717'; }}
          >
            Đã hiểu
          </button>
        </div>
      </div>
    </div>
  );
}

// Component hiển thị QR code an toàn, không phụ thuộc thư viện ngoài chưa install
function QRCodeSVG({ value, size = 190, marginSize = 4, title = "Mã QR nạp tiền Ví" }) {
  if (!value) return null;
  const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&margin=${marginSize}&data=${encodeURIComponent(value)}`;
  return (
    <img
      src={qrUrl}
      alt={title}
      width={size}
      height={size}
      style={{ display: "block", margin: "0 auto", borderRadius: "8px", background: "#FFFFFF", padding: "4px" }}
      loading="lazy"
    />
  );
}

const TYPES = {
  top_up: "Nạp tiền",
  withdraw: "Rút tiền",
  payment: "Thanh toán mua hàng",
  rental_payment: "Thanh toán thuê",
  rental_deposit: "Tạm giữ cọc",
  refund: "Hoàn tiền",
  deposit_refund: "Quyết toán cọc",
  adjustment: "Điều chỉnh",
  reversal: "Đảo giao dịch",
};

const STATUSES = {
  otp_pending: "Chờ OTP",
  pending: "Chờ thanh toán",
  queued: "Đang chờ xử lý",
  submitting: "Đang gửi lệnh",
  processing: "Đang xử lý",
  review: "Chờ đối soát",
  success: "Thành công",
  failed: "Không thành công",
  expired: "Hết hạn",
  reversed: "Đã đảo giao dịch",
};

const BANKS = [
  ["970436", "Vietcombank"],
  ["970407", "Techcombank"],
  ["970422", "MB Bank"],
  ["970418", "BIDV"],
  ["970415", "VietinBank"],
  ["970416", "ACB"],
  ["970432", "VPBank"],
  ["970423", "TPBank"],
  ["970403", "Sacombank"],
  ["970405", "Agribank"],
];

/**
 * Định dạng số tiền sang đơn vị tiền tệ VND theo chuẩn tiếng Việt.
 */
const money = (value) =>
  new Intl.NumberFormat("vi-VN", {
    style: "currency",
    currency: "VND",
    maximumFractionDigits: 0,
  }).format(value || 0);

/**
 * Component hiển thị nhãn trường nhập liệu cùng nội dung điều khiển bên trong.
 */
function Field({ label, children }) {
  return (
    <label className="vw-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * Chuyển đổi lỗi thao tác ví thành thông báo tiếng Việt dễ hiểu cho người dùng.
 */
function walletErrorMessage(error) {
  const message = error?.message || "";

  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return (
      "Không kết nối được tới hệ thống. " +
      "Nếu vừa gửi OTP hoặc xác nhận giao dịch, " +
      "hãy kiểm tra email và lịch sử trước khi thực hiện lại."
    );
  }

  return message || "Không thực hiện được thao tác. Vui lòng thử lại.";
}

/**
 * Trang quản lý ví Vestora gồm thiết lập mật khẩu ví, nạp tiền, rút tiền và lịch sử giao dịch.
 */
export default function WalletPage() {
  const [data, setData] = useState(null);

  const [history, setHistory] = useState({
    items: [],
    pages: 1,
    total: 0,
  });

  const [page, setPage] = useState(1);
  const [type, setType] = useState("all");
  const [status, setStatus] = useState("all");
  const [tab, setTab] = useState("topup");

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const loadingRef = useRef(null);
  const hasLoadedRef = useRef(false);
  const returnSyncRef = useRef(null);

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [setup, setSetup] = useState({
    password: "",
    confirmPassword: "",
    otp: "",
  });

  const [topupAmount, setTopupAmount] = useState("100000");
  const [payment, setPayment] = useState(null);
  const [now, setNow] = useState(() => Date.now());

  const hasActiveTopup = Boolean(
    payment &&
    ["pending", "review"].includes(payment.status) &&
    new Date(payment.expiresAt).getTime() > now
  );

  const activeTopupAmount = hasActiveTopup
    ? payment?.amount
    : null;

  useEffect(() => {
    if (activeTopupAmount == null) return;

    setTopupAmount(String(activeTopupAmount));
  }, [activeTopupAmount]);

  const [withdraw, setWithdraw] = useState({
    amount: "",
    bankBin: "970436",
    accountNumber: "",
    accountName: "",
    walletPassword: "",
  });

  const [pendingWithdrawal, setPendingWithdrawal] = useState(null);
  const [withdrawOtp, setWithdrawOtp] = useState("");

  // Cập nhật giao diện khi QR hết hạn.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  /**
   * Tải thông tin ví, lịch sử giao dịch theo bộ lọc và đồng bộ trạng thái nạp tiền đang chờ.
   */
  const load = useCallback(async () => {
    const key = JSON.stringify([page, type, status]);

    // Dùng chung request đang chạy nếu cùng bộ lọc.
    while (loadingRef.current) {
      const current = loadingRef.current;

      if (current.key === key) {
        return current.promise;
      }

      await current.promise.catch(() => { });
    }

    const request = {
      key,
      promise: (async () => {
        const result = await walletRequest();

        setData(result);

        if (!result.requiresSetup && result.wallet.status === "active") {
          const params = new URLSearchParams({
            page: String(page),
            type,
            status,
          });

          const list = await walletRequest(`/transactions?${params}`);

          setHistory(list);

          // Ưu tiên yêu cầu nạp đang hoạt động do backend trả về.
          // Không phụ thuộc vào trang hoặc bộ lọc lịch sử hiện tại.
          setPayment((current) => {
            const targetId = result.activeTopup?.id || current?.id;

            // Lịch sử được tải sau thông tin ví:
            // ưu tiên trạng thái mới hơn của cùng giao dịch.
            const latest = list.items.find(
              (item) => item.id === targetId
            );

            const next = latest || result.activeTopup || null;

            // Không để dữ liệu chờ thanh toán cũ ghi đè
            // giao dịch đã được xác nhận thành công.
            if (
              current?.status === "success" &&
              current.id === next?.id &&
              ["pending", "review"].includes(next.status)
            ) {
              return current;
            }

            return next;
          });
        }

        hasLoadedRef.current = true;
      })(),
    };

    loadingRef.current = request;

    try {
      await request.promise;
    } finally {
      if (loadingRef.current === request) {
        loadingRef.current = null;
      }
    }
  }, [page, type, status]);

  // Tải dữ liệu và tự cập nhật mỗi 5 giây.
  useEffect(() => {
    let active = true;

    load().catch((err) => {
      if (!active) return;

      if (!hasLoadedRef.current) {
        setError(walletErrorMessage(err));
      } else {
        console.warn("[wallet-refresh]", err.message);
      }
    });

    const timer = setInterval(() => {
      if (document.hidden || busyRef.current) return;

      load().catch((err) => {
        console.warn("[wallet-refresh]", err.message);
      });
    }, 5000);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [load]);

  // Đồng bộ khi quay về từ payOS.
  // Thành công cập nhật giao diện, lỗi mới hiện popup.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const orderCode = params.get("orderCode");

    if (!orderCode || !/^\d+$/.test(orderCode)) return;

    let active = true;

    // Tránh gọi lại cùng request khi Effect chạy lại.
    if (returnSyncRef.current?.orderCode !== orderCode) {
      returnSyncRef.current = {
        orderCode,
        promise: walletPost(`/top-ups/${orderCode}/sync`),
      };
    }

    returnSyncRef.current.promise
      .then(async (result) => {
        if (!active) return;

        setPayment(result.transaction);

        if (loadingRef.current) {
          await loadingRef.current.promise.catch(() => { });
        }

        if (active) {
          await load().catch((err) => {
            console.warn("[wallet-refresh]", err.message);
          });
        }
      })
      .catch((err) => {
        if (active) {
          setError(walletErrorMessage(err));
        }
      })
      .finally(() => {
        if (active && window.location.pathname === "/wallet") {
          window.history.replaceState({}, "", "/wallet");
        }
      });

    return () => {
      active = false;
    };
  }, [load]);

  /**
   * Thực thi thao tác ví an toàn chống bấm lặp rồi tự động làm mới dữ liệu ví.
   */
  async function run(action) {
    if (busyRef.current) return;

    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");

    try {
      // Nút Tải lại/Làm mới gọi run() không truyền action.
      if (typeof action !== "function") {
        await load();
        return;
      }

      await action();

      // Thao tác đã thành công.
      // Lỗi tải lại không làm thay đổi kết quả thao tác vừa thực hiện.
      try {
        if (loadingRef.current) {
          await loadingRef.current.promise.catch(() => { });
        }

        await load();
      } catch (refreshError) {
        console.warn("[wallet-refresh]", refreshError.message);
      }
    } catch (err) {
      setNotice("");
      setError(walletErrorMessage(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /**
   * Đóng và xóa các thông báo lỗi hoặc kết quả thao tác trên trang ví.
   */
  function closeNotification() {
    setError("");
    setNotice("");
  }

  /**
   * Cập nhật giá trị các trường thông tin trong biểu mẫu yêu cầu rút tiền.
   */
  function changeWithdraw(event) {
    const { name, value } = event.target;

    setWithdraw((current) => ({
      ...current,
      [name]: value,
    }));
  }

  /**
   * Gửi yêu cầu thiết lập mật khẩu ví bằng mã OTP và đặt lại biểu mẫu.
   */
  function submitSetup(event) {
    event.preventDefault();

    run(async () => {
      const result = await walletPost("/password/setup", setup);

      setNotice(result.message);

      setSetup({
        password: "",
        confirmPassword: "",
        otp: "",
      });
    });
  }

  /**
   * Gửi yêu cầu tạo giao dịch nạp tiền vào ví khi chưa có phiên nạp đang hoạt động.
   */
  function submitTopup(event) {
    event.preventDefault();

    if (hasActiveTopup) return;

    run(async () => {
      const result = await walletPost("/top-ups", {
        amount: Number(topupAmount),
      });

      if (!result.transaction) {
        throw new Error("Máy chủ chưa trả về yêu cầu nạp tiền.");
      }

      setPayment(result.transaction);
      setTopupAmount(String(result.transaction.amount));

      // Không hiện popup thành công.
      // Nếu QR đang được tạo, các lần load() sau sẽ cập nhật.
    });
  }

  /**
   * Gửi yêu cầu rút tiền kèm mã OTP xác thực và xóa mật khẩu ví đã nhập.
   */
  function requestWithdrawal(event) {
    event.preventDefault();

    run(async () => {
      const result = await walletPost("/withdrawals/send-otp", {
        ...withdraw,
        amount: Number(withdraw.amount),
      });

      setPendingWithdrawal(result.transaction);
      setWithdrawOtp("");
      setNotice(result.message);

      setWithdraw((current) => ({
        ...current,
        walletPassword: "",
      }));
    });
  }

  /**
   * Xác nhận hoàn tất giao dịch rút tiền bằng mã OTP và xóa trạng thái chờ xác thực.
   */
  function confirmWithdrawal(event) {
    event.preventDefault();

    run(async () => {
      const result = await walletPost("/withdrawals/confirm", {
        transactionId: pendingWithdrawal.id,
        otp: withdrawOtp,
      });

      setNotice(result.message);
      setPendingWithdrawal(null);
      setWithdrawOtp("");
    });
  }

  const wallet = data?.wallet;
  const isLocked = wallet && wallet.status !== "active";
  const insufficientBalance = (wallet?.availableBalance || 0) < 10000;

  return (
    <div className="vw-page">
      <Navbar />

      <main className="vw-main">
        <nav className="vw-breadcrumb" aria-label="Đường dẫn">
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <Link to="/profile">Tài khoản</Link>
          <span>/</span>
          <span>Ví của tôi</span>
        </nav>

        <header className="vw-heading">
          <div>
            <p className="vw-eyebrow">VESTORA · TÀI KHOẢN</p>
            <h1>Ví của tôi</h1>
            <p>Quản lý số dư và theo dõi các giao dịch của bạn.</p>
          </div>

          <Link className="vw-secondary" to="/profile">
            Về hồ sơ
          </Link>
        </header>

        <WalletNotificationModal
          show={Boolean(error || notice)}
          isError={Boolean(error)}
          message={error || notice}
          onClose={closeNotification}
        />

        {!data ? (
          <section className="vw-card">
            <p>{error ? "Chưa tải được Ví." : "Đang tải Ví..."}</p>

            <button
              type="button"
              className="vw-secondary"
              onClick={() => run()}
              disabled={busy}
            >
              Tải lại
            </button>
          </section>
        ) : data.requiresSetup ? (
          <section className="vw-card vw-setup">
            <p className="vw-eyebrow">BẢO MẬT VÍ</p>
            <h2>Thiết lập mật khẩu Ví</h2>

            <p>
              Tạo mật khẩu riêng và xác nhận email trước khi sử dụng Ví.
              OTP được gửi đến {data.email}.
            </p>

            <form onSubmit={submitSetup}>
              <fieldset disabled={busy}>
                <Field label="Mật khẩu Ví">
                  <input
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={setup.password}
                    onChange={(event) =>
                      setSetup({
                        ...setup,
                        password: event.target.value,
                      })
                    }
                  />
                </Field>

                <p className="vw-hint">
                  Ít nhất 8 ký tự, có chữ hoa, chữ thường, số và ký tự
                  đặc biệt; không chứa khoảng trắng.
                </p>

                <Field label="Nhập lại mật khẩu Ví">
                  <input
                    type="password"
                    autoComplete="new-password"
                    required
                    value={setup.confirmPassword}
                    onChange={(event) =>
                      setSetup({
                        ...setup,
                        confirmPassword: event.target.value,
                      })
                    }
                  />
                </Field>

                <div className="vw-otp-row">
                  <Field label="OTP email">
                    <input
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]{6}"
                      maxLength={6}
                      required
                      value={setup.otp}
                      onChange={(event) =>
                        setSetup({
                          ...setup,
                          otp: event.target.value.replace(/\D/g, ""),
                        })
                      }
                    />
                  </Field>

                  <button
                    type="button"
                    className="vw-secondary"
                    onClick={() =>
                      run(async () => {
                        const result = await walletPost(
                          "/password/send-otp"
                        );

                        setNotice(result.message);
                      })
                    }
                  >
                    Gửi OTP
                  </button>
                </div>

                <button className="vw-primary" type="submit">
                  {busy ? "Đang xử lý..." : "Kích hoạt Ví"}
                </button>
              </fieldset>
            </form>
          </section>
        ) : (
          <>
            <section className="vw-balances">
              <article className="vw-balance-main">
                <span>Số dư khả dụng</span>
                <strong>{money(wallet.availableBalance)}</strong>
                <p>Sẵn sàng cho giao dịch tiếp theo của bạn.</p>
              </article>

              <article className="vw-card vw-balance-small">
                <span>Tổng số dư</span>
                <strong>{money(wallet.balance)}</strong>
              </article>

              <article className="vw-card vw-balance-small">
                <span>Đang khóa</span>
                <strong>{money(wallet.lockedBalance)}</strong>
                <small>Các yêu cầu rút đang được xử lý.</small>
              </article>
            </section>

            {isLocked ? (
              <div className="vw-message vw-error">
                Ví đang bị khóa. Vui lòng liên hệ shop để kiểm tra.
              </div>
            ) : (
              <>
                <section className="vw-card vw-actions">
                  <div className="vw-tabs">
                    <button
                      type="button"
                      className={tab === "topup" ? "is-active" : ""}
                      onClick={() => setTab("topup")}
                      aria-pressed={tab === "topup"}
                    >
                      Nạp tiền
                    </button>

                    <button
                      type="button"
                      className={tab === "withdraw" ? "is-active" : ""}
                      onClick={() => setTab("withdraw")}
                      aria-pressed={tab === "withdraw"}
                    >
                      Rút tiền
                    </button>
                  </div>

                  {tab === "topup" ? (
                    <div className="vw-action-grid">
                      <form onSubmit={submitTopup}>
                        <h2>Nạp vào Ví</h2>

                        <p className="vw-muted">
                          Thanh toán qua mã QR hoặc trang thanh toán.
                        </p>

                        <fieldset disabled={busy || hasActiveTopup}>
                          <Field label="Số tiền nạp (VND)">
                            <input
                              type="number"
                              min={10000}
                              max={20000000}
                              step={1}
                              required
                              value={topupAmount}
                              onChange={(event) =>
                                setTopupAmount(event.target.value)
                              }
                            />
                          </Field>

                          <div className="vw-presets">
                            {[100000, 200000, 500000].map((amount) => (
                              <button
                                type="button"
                                key={amount}
                                onClick={() =>
                                  setTopupAmount(String(amount))
                                }
                              >
                                {money(amount)}
                              </button>
                            ))}
                          </div>

                          <button className="vw-primary" type="submit">
                            {busy
                              ? "Đang xử lý..."
                              : hasActiveTopup
                                ? "Đang có yêu cầu nạp tiền"
                                : "Tạo mã nạp tiền"}
                          </button>
                        </fieldset>

                        {hasActiveTopup && (
                          <p className="vw-hint">
                            Bạn đang có yêu cầu nạp {money(payment.amount)}.
                            Có thể tạo yêu cầu khác sau khi thanh toán xong
                            hoặc yêu cầu hiện tại hết hạn.
                          </p>
                        )}
                      </form>

                      <div className="vw-payment-box">
                        {payment?.status === "success" ? (
                          <p>
                            Đã nạp thành công {money(payment.amount)}.
                          </p>
                        ) : hasActiveTopup &&
                          payment.status === "pending" &&
                          payment.qrCode ? (
                          <>
                            <QRCodeSVG
                              value={payment.qrCode}
                              size={190}
                              marginSize={4}
                              title="Mã QR nạp tiền Ví"
                            />

                            <strong>{money(payment.amount)}</strong>

                            <a
                              href={payment.checkoutUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="vw-secondary"
                            >
                              Mở trang thanh toán
                            </a>

                            <p className="vw-hint">
                              Mã QR có hiệu lực đến{" "}
                              {new Date(
                                payment.expiresAt
                              ).toLocaleTimeString("vi-VN")}.
                              Số dư tự cập nhật sau khi xác nhận
                              thanh toán.
                            </p>
                          </>
                        ) : hasActiveTopup ? (
                          <p>
                            {payment.status === "review"
                              ? "Yêu cầu đang chờ đối soát. Hệ thống sẽ tự cập nhật."
                              : "Đang tạo mã QR. Vui lòng chờ hệ thống cập nhật."}
                          </p>
                        ) : (
                          <p>
                            Tạo yêu cầu nạp tiền để hiển thị mã QR.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : pendingWithdrawal ? (
                    <form
                      className="vw-withdraw-form"
                      onSubmit={confirmWithdrawal}
                    >
                      <h2>Xác nhận rút tiền</h2>

                      <div className="vw-confirm-summary">
                        <strong>
                          {money(pendingWithdrawal.amount)}
                        </strong>

                        <p>
                          Tài khoản nhận:{" "}
                          {pendingWithdrawal.bankAccount}
                        </p>

                        <p>
                          Mã ngân hàng: {pendingWithdrawal.bankBin}
                        </p>
                      </div>

                      <fieldset disabled={busy}>
                        <Field label="OTP đã gửi đến email tài khoản">
                          <input
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            pattern="[0-9]{6}"
                            maxLength={6}
                            required
                            value={withdrawOtp}
                            onChange={(event) =>
                              setWithdrawOtp(
                                event.target.value.replace(/\D/g, "")
                              )
                            }
                          />
                        </Field>

                        <div className="vw-button-row">
                          <button className="vw-primary" type="submit">
                            Xác nhận rút
                          </button>

                          <button
                            type="button"
                            className="vw-secondary"
                            onClick={() => {
                              setPendingWithdrawal(null);
                              setWithdrawOtp("");
                            }}
                          >
                            Quay lại
                          </button>
                        </div>

                        <p className="vw-hint">
                          OTP có hiệu lực 5 phút. Yêu cầu chưa xác nhận
                          sẽ tự hết hạn.
                        </p>
                      </fieldset>
                    </form>
                  ) : (
                    <form
                      className="vw-withdraw-form"
                      onSubmit={requestWithdrawal}
                    >
                      <h2>Rút về tài khoản ngân hàng</h2>

                      <p className="vw-muted">
                        Khả dụng: {money(wallet.availableBalance)}
                      </p>

                      {insufficientBalance && (
                        <p className="vw-hint">
                          Cần ít nhất 10.000đ số dư khả dụng để rút tiền.
                        </p>
                      )}

                      <fieldset disabled={busy || insufficientBalance}>
                        <div className="vw-two-columns">
                          <Field label="Số tiền rút (VND)">
                            <input
                              name="amount"
                              type="number"
                              min={10000}
                              max={Math.min(
                                Math.max(
                                  10000,
                                  wallet.availableBalance || 0
                                ),
                                20000000
                              )}
                              step={1}
                              required
                              value={withdraw.amount}
                              onChange={changeWithdraw}
                            />
                          </Field>

                          <Field label="Ngân hàng">
                            <select
                              name="bankBin"
                              value={withdraw.bankBin}
                              onChange={changeWithdraw}
                            >
                              {BANKS.map(([bin, name]) => (
                                <option key={bin} value={bin}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </Field>

                          <Field label="Số tài khoản">
                            <input
                              name="accountNumber"
                              inputMode="numeric"
                              pattern="[0-9]{6,20}"
                              required
                              value={withdraw.accountNumber}
                              onChange={changeWithdraw}
                            />
                          </Field>

                          <Field label="Tên chủ tài khoản">
                            <input
                              name="accountName"
                              minLength={2}
                              maxLength={100}
                              required
                              value={withdraw.accountName}
                              onChange={changeWithdraw}
                            />
                          </Field>
                        </div>

                        <Field label="Mật khẩu Ví">
                          <input
                            name="walletPassword"
                            type="password"
                            autoComplete="current-password"
                            required
                            value={withdraw.walletPassword}
                            onChange={changeWithdraw}
                          />
                        </Field>

                        <button className="vw-primary" type="submit">
                          {busy
                            ? "Đang xử lý..."
                            : "Tiếp tục · Gửi OTP"}
                        </button>
                      </fieldset>
                    </form>
                  )}
                </section>

                <section className="vw-card vw-history">
                  <div className="vw-history-heading">
                    <div>
                      <p className="vw-eyebrow">
                        GIAO DỊCH CỦA BẠN
                      </p>
                      <h2>Lịch sử giao dịch</h2>
                    </div>

                    <button
                      type="button"
                      className="vw-secondary"
                      onClick={() => run()}
                      disabled={busy}
                    >
                      Làm mới
                    </button>
                  </div>

                  <div className="vw-filters">
                    <select
                      aria-label="Lọc loại giao dịch"
                      value={type}
                      onChange={(event) => {
                        setType(event.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="all">Tất cả giao dịch</option>

                      {Object.entries(TYPES).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Lọc trạng thái"
                      value={status}
                      onChange={(event) => {
                        setStatus(event.target.value);
                        setPage(1);
                      }}
                    >
                      <option value="all">Tất cả trạng thái</option>

                      {Object.entries(STATUSES).map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {history.items.length === 0 ? (
                    <div className="vw-empty">
                      Chưa có giao dịch phù hợp.
                    </div>
                  ) : (
                    <div className="vw-table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Giao dịch</th>
                            <th>Thời gian</th>
                            <th>Số tiền</th>
                            <th>Trạng thái</th>
                          </tr>
                        </thead>

                        <tbody>
                          {history.items.map((item) => {
                            const completed = item.status === 'success';

                            const settlement = item.rentalSettlement;

                            const hasSettlement =
                              settlement && !settlement.unavailable;

                            const displayedAmount = hasSettlement
                              ? settlement.refunded
                              : item.amount;

                            const credit = hasSettlement
                              ? true
                              : item.direction === 'credit';

                            return (
                              <tr key={item.id}>
                                <td>
                                  <strong>
                                    {hasSettlement
                                      ? 'Quyết toán cọc'
                                      : TYPES[item.type] || item.type}
                                  </strong>

                                  <small>{item.code}</small>
                                  {hasSettlement && (
                                    <div
                                      style={{
                                        fontSize: 13,
                                        marginTop: 8,
                                        lineHeight: 1.8,
                                      }}
                                    >
                                      <div>
                                        Phiếu nghiệm thu: {settlement.returnCode}
                                      </div>

                                      <div>
                                        Cọc quyết toán:{' '}
                                        <strong>
                                          {money(settlement.depositSettled)}
                                        </strong>
                                      </div>

                                      <div>
                                        Phí quá hạn trừ từ cọc:{' '}
                                        <strong>
                                          {money(settlement.lateFee)}
                                        </strong>
                                      </div>

                                      <div>
                                        Bồi thường hỏng/mất trừ từ cọc:{' '}
                                        <strong>
                                          {money(settlement.damageFee)}
                                        </strong>
                                      </div>

                                      {(settlement.items || [])
                                        .filter(row => row.inspectionResult !== 'ok')
                                        .map((row, index) => (
                                          <div key={`${row.itemCode}:${index}`}>
                                            {row.itemCode}: đánh giá{' '}
                                            {money(row.assessedDamageFee)},{' '}
                                            thực trừ từ cọc{' '}
                                            {money(row.collectedDamageFee)}.
                                            {row.note && ` Ghi chú: ${row.note}`}
                                          </div>
                                        ))}

                                      {settlement.note && (
                                        <div>
                                          Ghi chú: {settlement.note}
                                        </div>
                                      )}
                                    </div>
                                  )}

                                  {settlement?.unavailable && (
                                    <small>
                                      Chưa đọc được chi tiết quyết toán.
                                      Cần kiểm tra phiếu nghiệm thu.
                                    </small>
                                  )}

                                  {item.bankAccount && (
                                    <small>{item.bankAccount}</small>
                                  )}

                                  {item.type === "withdraw" &&
                                    item.status === "otp_pending" && (
                                      <button
                                        type="button"
                                        className="vw-text-button"
                                        disabled={busy}
                                        onClick={() => {
                                          setTab("withdraw");
                                          setPendingWithdrawal(item);
                                          setWithdrawOtp("");
                                        }}
                                      >
                                        Nhập OTP
                                      </button>
                                    )}
                                </td>

                                <td>
                                  {new Date(
                                    item.createdAt
                                  ).toLocaleString("vi-VN")}
                                </td>

                                <td
                                  className={
                                    completed && credit
                                      ? 'vw-credit'
                                      : ''
                                  }
                                >
                                  {completed && displayedAmount > 0
                                    ? credit
                                      ? '+'
                                      : '−'
                                    : ''}

                                  {money(displayedAmount)}

                                  {hasSettlement && (
                                    <small>Hoàn về ví</small>
                                  )}
                                </td>

                                <td>
                                  <span
                                    className={`vw-badge vw-status-${item.status}`}
                                  >
                                    {STATUSES[item.status] ||
                                      item.status}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="vw-pagination">
                    <button
                      type="button"
                      className="vw-secondary"
                      disabled={page <= 1 || busy}
                      onClick={() => setPage((value) => value - 1)}
                    >
                      Trước
                    </button>

                    <span>
                      Trang {page}/{history.pages}
                    </span>

                    <button
                      type="button"
                      className="vw-secondary"
                      disabled={page >= history.pages || busy}
                      onClick={() => setPage((value) => value + 1)}
                    >
                      Sau
                    </button>
                  </div>
                </section>
              </>
            )}
          </>
        )}
      </main>

      <Footer />
    </div>
  );
}