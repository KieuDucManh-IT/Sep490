import http from "node:http";
import https from "node:https";
import { PayOS } from "@payos/node";

const PAYOS_PAYOUT_HOST = "api-merchant.payos.vn";
const PAYOUT_TIMEOUT_MS = 15000;

let collectClient;
let payoutClient;

/**
 * Đọc và kiểm tra bộ thông số cấu hình payOS từ biến môi trường theo tiền tố
 */
function config(prefix) {
  const names = ["CLIENT_ID", "API_KEY", "CHECKSUM_KEY"];

  const values = names.map((name) => {
    const value = process.env[`${prefix}_${name}`]?.trim();

    if (!value) {
      throw new Error(`Thiếu ${prefix}_${name}`);
    }

    return value;
  });

  return {
    clientId: values[0],
    apiKey: values[1],
    checksumKey: values[2],
    timeout: 15000,
    maxRetries: 0,
    logLevel: "off",
  };
}

/**
 * Khởi tạo và trả về singleton payOS client cho luồng thu tiền nạp ví
 */
export function getCollectClient() {
  collectClient ||= new PayOS(config("PAYOS"));
  return collectClient;
}

/**
 * Khởi tạo và trả về singleton payOS client cho luồng chi tiền rút ví
 */
function getPayoutClient() {
  payoutClient ||= new PayOS(config("PAYOS_PAYOUT"));
  return payoutClient;
}

/**
 * Kiểm tra tính hợp lệ của cấu hình payOS cho chức năng chi tiền rút ví
 */
export function checkPayoutConfig() {
  getPayoutClient();
}

/**
 * Lấy URL proxy tĩnh từ biến môi trường để gửi yêu cầu rút tiền tới payOS
 */
function getPayoutProxyUrl() {
  return (
    process.env.PAYOS_PAYOUT_PROXY_URL ||
    process.env.FIXIE_URL ||
    ""
  ).trim();
}

/**
 * Gửi HTTPS request tới api-merchant.payos.vn thông qua HTTP/HTTPS CONNECT proxy (như Fixie)
 * để giữ cố định địa chỉ IP gọi ra mà không cần thêm dependency ngoài.
 */
function requestViaProxy({ proxyUrl, path, method, headers, body, onTunnelReady }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let connectReq = null;
    let targetReq = null;
    let tunnelSocket = null;

    /**
     * Đóng kết nối proxy, hủy timer và từ chối promise khi yêu cầu qua proxy lỗi
     */
    const finishError = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connectReq?.destroy();
      targetReq?.destroy();
      tunnelSocket?.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      finishError(
        Object.assign(new Error("Yêu cầu qua proxy bị quá thời gian chờ"), {
          name: "TimeoutError",
        })
      );
    }, PAYOUT_TIMEOUT_MS);

    let parsed;
    try {
      parsed = new URL(proxyUrl);
    } catch {
      finishError(new Error("PAYOS_PAYOUT_PROXY_URL / FIXIE_URL không hợp lệ"));
      return;
    }

    const isHttpsProxy = parsed.protocol === "https:";
    const proxyTransport = isHttpsProxy ? https : http;
    const proxyPort = parsed.port ? Number(parsed.port) : (isHttpsProxy ? 443 : 80);

    const connectHeaders = {
      Host: `${PAYOS_PAYOUT_HOST}:443`,
    };
    if (parsed.username || parsed.password) {
      const user = decodeURIComponent(parsed.username);
      const pass = decodeURIComponent(parsed.password);
      connectHeaders["Proxy-Authorization"] = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
    }

    connectReq = proxyTransport.request({
      hostname: parsed.hostname,
      port: proxyPort,
      ...(isHttpsProxy ? { servername: parsed.hostname } : {}),
      method: "CONNECT",
      path: `${PAYOS_PAYOUT_HOST}:443`,
      headers: connectHeaders,
    });

    connectReq.on("error", (err) => {
      err.message = `[Proxy CONNECT] ${err.message}`;
      finishError(err);
    });

    connectReq.on("connect", (res, socket, head) => {
      tunnelSocket = socket;
      if (res.statusCode !== 200) {
        finishError(
          new Error(`[Proxy CONNECT] thất bại với mã ${res.statusCode}`)
        );
        return;
      }

      if (head?.length) {
        socket.unshift(head);
      }

      onTunnelReady?.();

      const requestHeaders = { ...headers };
      if (body !== undefined) {
        requestHeaders["Content-Length"] = Buffer.byteLength(body, "utf8");
      }

      targetReq = https.request(
        {
          hostname: PAYOS_PAYOUT_HOST,
          port: 443,
          servername: PAYOS_PAYOUT_HOST,
          path,
          method,
          headers: requestHeaders,
          socket,
          agent: false,
        },
        (targetRes) => {
          const chunks = [];
          targetRes.on("data", (chunk) => chunks.push(chunk));
          targetRes.on("end", () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const rawText = Buffer.concat(chunks).toString("utf8");
            let data = null;
            try {
              data = rawText ? JSON.parse(rawText) : null;
            } catch {
              data = null;
            }
            resolve({
              ok: targetRes.statusCode >= 200 && targetRes.statusCode < 300,
              status: targetRes.statusCode,
              data,
            });
          });
        }
      );

      targetReq.on("error", (err) => {
        err.message = `[Proxy Target] ${err.message}`;
        finishError(err);
      });
      if (body !== undefined) {
        targetReq.write(body);
      }
      targetReq.end();
    });

    connectReq.end();
  });
}

/**
 * Gửi yêu cầu tạo hoặc tra cứu lệnh chi payOS kèm chữ ký trực tiếp hoặc qua proxy
 */
async function payoutRequest(path, body, idempotencyKey, deadline) {
  const creating = Boolean(body);
  let requestStarted = false;

  try {
    const client = getPayoutClient();
    const credentials = config("PAYOS_PAYOUT");

    const headers = {
      "Content-Type": "application/json",
      "x-client-id": credentials.clientId,
      "x-api-key": credentials.apiKey,
    };

    if (creating) {
      headers["x-idempotency-key"] = idempotencyKey;

      headers["x-signature"] = await client.crypto.createSignature(
        credentials.checksumKey,
        body
      );
    }

    const payload = creating ? JSON.stringify(body) : undefined;

    // Kiểm tra lại hạn ngay trước khi gửi yêu cầu.
    if (creating && deadline != null) {
      const time = new Date(deadline).getTime();

      if (!Number.isFinite(time) || time <= Date.now()) {
        throw Object.assign(
          new Error("Hết thời hạn gửi lệnh rút"),
          {
            publicMessage: "Yêu cầu rút đã hết thời hạn gửi lệnh.",
          }
        );
      }
    }

    const proxyUrl = getPayoutProxyUrl();
    let status;
    let ok;
    let data;

    if (proxyUrl) {
      const proxied = await requestViaProxy({
        proxyUrl,
        path,
        method: creating ? "POST" : "GET",
        headers,
        body: payload,
        /**
         * Đánh dấu yêu cầu đã bắt đầu gửi khi kết nối đường hầm proxy sẵn sàng
         */
        onTunnelReady: () => {
          requestStarted = true;
        },
      });
      ok = proxied.ok;
      status = proxied.status;
      data = proxied.data;
    } else {
      requestStarted = true;
      const response = await fetch(
        `https://${PAYOS_PAYOUT_HOST}${path}`,
        {
          method: creating ? "POST" : "GET",
          headers,
          ...(creating ? { body: payload } : {}),
          signal: AbortSignal.timeout(PAYOUT_TIMEOUT_MS),
        }
      );
      ok = response.ok;
      status = response.status;
      data = await response.json().catch(() => null);
    }

    if (!ok || data?.code !== "00") {
      const error = new Error(
        data?.desc || "Phản hồi payOS không hợp lệ"
      );

      error.httpStatus = status;
      error.providerCode = data?.code;

      error.publicMessage = [401, 403].includes(status)
        ? "Dịch vụ chuyển tiền từ chối kết nối của hệ thống."
        : "Chưa xác minh được kết quả từ dịch vụ chuyển tiền.";

      // GET bị 403 không được coi là tạo lệnh thất bại.
      error.payoutNotCreated =
        creating &&
        [401, 403].includes(status) &&
        data?.code !== "00";

      throw error;
    }

    return data.data;
  } catch (error) {
    // Lỗi xảy ra trước khi gửi request: chắc chắn chưa tạo lệnh.
    if (creating && !requestStarted) {
      error.payoutNotCreated = true;
    }

    error.viaProxy = Boolean(getPayoutProxyUrl());
    error.operation = creating ? "CREATE" : "LOOKUP";
    throw error;
  }
}

/**
 * Gửi yêu cầu tạo lệnh chi payOS chuyển tiền rút ví tới tài khoản ngân hàng
 */
export function createPayout(transaction, bank) {
  return payoutRequest(
    "/v1/payouts",
    {
      referenceId: transaction.code,
      amount: transaction.amount,
      description: "Rut vi VESTORA",
      toBin: bank.bankBin,
      toAccountNumber: bank.accountNumber,
    },
    transaction.code,
    transaction.withdrawDeadlineAt
  );
}

/**
 * Tra cứu thông tin lệnh chi payOS theo payoutId hoặc mã tham chiếu giao dịch
 */
export async function findPayout(transaction) {
  if (transaction.payoutId) {
    return payoutRequest(
      `/v1/payouts/${encodeURIComponent(transaction.payoutId)}`
    );
  }

  const query = new URLSearchParams({
    referenceId: transaction.code,
    limit: "2",
  });

  const data = await payoutRequest(`/v1/payouts?${query}`);

  const items = Object.values(data.payouts || {}).filter(
    (item) => item.referenceId === transaction.code
  );

  if (items.length > 1) {
    throw new Error("Có nhiều lệnh chi trùng mã tham chiếu");
  }

  return items[0] || null;
}