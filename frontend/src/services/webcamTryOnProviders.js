import { createDecartClient, models } from "@decartai/sdk";
import apiClient from "./api";

const IKAWN_SDK_URL = "https://api.ikawn.com/sdk/mirror.js";

export const DECART_REALTIME_MODEL = models.realtime("lucy-vton-3.6");

export const TRYON_PROMPT =
  "Dress the person in the garment shown in the reference image. " +
  "Preserve the person's face and pose.";

export const WEBCAM_PROVIDER_LABELS = {
  decart: "Decart AI",
  ikawn: "iKawn Mirror (Dự phòng)",
  photo: "Replicate AI (Ảnh chụp dự phòng)",
};

let ikawnSdkPromise = null;

/**
 * Tải động Browser SDK của iKawn Mirror từ CDN chính thức.
 * Dùng webpackIgnore để Webpack 5 (react-scripts) không cố bundle URL ngoài.
 */
export async function loadIkawnMirrorSdk() {
  if (!ikawnSdkPromise) {
    ikawnSdkPromise = import(/* webpackIgnore: true */ IKAWN_SDK_URL).catch((err) => {
      ikawnSdkPromise = null;
      throw new Error(
        `Không tải được thư viện iKawn Mirror SDK (${err?.message || "Lỗi mạng"}).`
      );
    });
  }

  const sdk = await ikawnSdkPromise;
  const createMirrorClient = sdk?.createMirrorClient || sdk?.default?.createMirrorClient;
  const prepareMirrorRuntime = sdk?.prepareMirrorRuntime || sdk?.default?.prepareMirrorRuntime;

  if (typeof createMirrorClient !== "function") {
    ikawnSdkPromise = null;
    throw new Error("Thư viện iKawn Mirror SDK không hợp lệ.");
  }

  if (typeof prepareMirrorRuntime === "function") {
    await prepareMirrorRuntime();
  }

  return { createMirrorClient, prepareMirrorRuntime };
}

/**
 * Yêu cầu backend khởi tạo phiên webcam try-on (tự động chuyển provider khi có lỗi).
 */
export async function requestWebcamTryOnSession({
  provider = "auto",
  excludeProviders = [],
  capability = "tryon",
  queue = true,
  idempotencyKey,
  signal,
} = {}) {
  return apiClient.post(
    "/try-on/webcam/session",
    {
      provider,
      excludeProviders,
      capability,
      queue,
      idempotencyKey,
    },
    {
      signal,
      timeout: 25_000,
    }
  );
}

/**
 * Đóng phiên iKawn trên backend (best-effort để tránh phát sinh thời gian chờ).
 */
export function endIkawnSessionBestEffort(sessionId) {
  if (!sessionId || typeof sessionId !== "string") return Promise.resolve();
  return apiClient
    .post(
      "/try-on/webcam/ikawn/end",
      { sessionId },
      { timeout: 8_000 }
    )
    .catch(() => null);
}

/**
 * Kết nối luồng webcam tới Decart AI (lucy-vton-3.6).
 */
export async function connectDecartWebcam({
  cameraStream,
  garmentBlob,
  sessionData,
  onRemoteStream,
  onError,
  onSessionEnded,
  onDisconnected,
}) {
  if (!sessionData?.apiKey) {
    throw new Error("Backend không trả về token Decart hợp lệ.");
  }

  const client = createDecartClient({
    apiKey: sessionData.apiKey,
  });

  const rt = await client.realtime.connect(cameraStream, {
    model: DECART_REALTIME_MODEL,
    retries: 0,
    initialState: {
      image: garmentBlob,
      prompt: {
        text: TRYON_PROMPT,
        enhance: false,
      },
    },
    onRemoteStream,
  });

  rt.on("error", (error) => {
    onError?.(error);
  });

  rt.on("sessionEnded", () => {
    onSessionEnded?.();
  });

  rt.on("connectionChange", (state) => {
    if (state === "disconnected") {
      onDisconnected?.();
    }
  });

  return {
    provider: "decart",
    /**
     * Ngắt kết nối phiên thử đồ trực tiếp qua webcam của nhà cung cấp Decart
     */
    disconnect: () => {
      try {
        return rt.disconnect();
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * Kết nối luồng webcam tới iKawn Mirror (dịch vụ backup WebRTC giống Decart AI).
 */
export async function connectIkawnWebcam({
  cameraStream,
  garmentBlob,
  initialSession,
  idempotencyKey,
  signal,
  onRemoteStream,
  onError,
  onStage,
}) {
  const { createMirrorClient } = await loadIkawnMirrorSdk();

  let pendingInitialSession = initialSession || null;
  let activeSessionId =
    initialSession?.id || initialSession?.session_id || null;

  const mirror = createMirrorClient({
    /**
     * Cung cấp phiên kết nối iKawn Mirror từ cache hoặc khởi tạo phiên mới từ backend
     */
    sessionProvider: async ({ capability, queue }) => {
      if (pendingInitialSession) {
        const cached = pendingInitialSession;
        pendingInitialSession = null;
        return cached;
      }

      const next = await requestWebcamTryOnSession({
        provider: "ikawn",
        excludeProviders: ["decart"],
        capability: capability || "tryon",
        queue: queue !== false,
        idempotencyKey: idempotencyKey || crypto.randomUUID(),
        signal,
      });

      const sessionPayload = next?.session || next;
      activeSessionId =
        sessionPayload?.id || sessionPayload?.session_id || activeSessionId;
      return sessionPayload;
    },
    /**
     * Chuyển tiếp sự kiện lỗi từ iKawn Mirror SDK về callback xử lý lỗi
     */
    onError: (error) => {
      onError?.(error);
    },
    /**
     * Chuyển tiếp thông tin giai đoạn kết nối iKawn Mirror về callback theo dõi
     */
    onStage: (stageInfo) => {
      onStage?.(stageInfo);
    },
  });

  const live = await mirror.connect(cameraStream, {
    capability: "tryon",
    referenceImage: garmentBlob,
    prompt: TRYON_PROMPT,
    signal,
    onRemoteStream,
  });

  return {
    provider: "ikawn",
    sessionId: activeSessionId,
    /**
     * Cập nhật ảnh trang phục tham chiếu trong phiên thử đồ iKawn đang hoạt động
     */
    updateGarment: (nextGarmentBlob) => live?.set?.({ referenceImage: nextGarmentBlob }),
    /**
     * Ngắt kết nối luồng iKawn Mirror và gửi yêu cầu đóng phiên về backend
     */
    disconnect: async () => {
      try {
        await live?.disconnect?.();
      } catch {
        // Bỏ qua lỗi khi đã đóng kết nối
      } finally {
        if (activeSessionId) {
          endIkawnSessionBestEffort(activeSessionId);
        }
      }
    },
  };
}

/**
 * Chụp một khung hình từ phần tử video webcam để dùng làm ảnh đầu vào cho Photo Try-On dự phòng.
 */
export async function captureVideoFrameAsFile(
  videoElement,
  filename = `vestora-webcam-${Date.now()}.jpg`
) {
  if (!videoElement || !videoElement.videoWidth || !videoElement.videoHeight) {
    throw new Error("Camera chưa có khung hình hợp lệ để chụp.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = videoElement.videoWidth;
  canvas.height = videoElement.videoHeight;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Trình duyệt không hỗ trợ xử lý khung hình.");
  }

  ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);

  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.92)
  );

  if (!blob) {
    throw new Error("Không tạo được ảnh chụp từ camera.");
  }

  return new File([blob], filename, { type: "image/jpeg" });
}
