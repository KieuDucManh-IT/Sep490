import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  ArrowUpRight,
  Camera,
  Check,
  CircleAlert,
  Clock3,
  Download,
  Film,
  Info,
  LoaderCircle,
  Move,
  RefreshCw,
  Shirt,
  Sparkles,
  Square,
  Sun,
  Upload,
} from "lucide-react";

import Navbar from "../../components/Navbar";
import Footer from "../../components/Footer";
import { API_BASE } from "../../services/api";
import productService from "../../services/productService";
import { selectionImages } from "../../services/cart/productSelection";
import tryOnApi from "../../services/tryOnApi";
import {
  DECART_REALTIME_MODEL,
  WEBCAM_PROVIDER_LABELS,
  captureVideoFrameAsFile,
  connectDecartWebcam,
  connectIkawnWebcam,
  requestWebcamTryOnSession,
} from "../../services/webcamTryOnProviders";
import useTryOnVideo from "../../hook/useTryOnVideo";
import "../../styles/WebcamTryOnPage.css";

const SESSION_SECONDS = 30;
const DECART_HANDSHAKE_TIMEOUT_MS = 18_000;

/**
 * Hủy phiên thử đồ webcam hiện tại, dừng bộ đếm thời gian, luồng camera và kết nối AI.
 */
function dispose(session) {
  if (!session) return;

  session.cancelled = true;
  session.abort.abort();

  clearTimeout(session.timer);
  clearTimeout(session.startTimer);
  clearTimeout(session.attemptTimer);
  clearInterval(session.countdown);

  session.camera?.getTracks().forEach((track) => track.stop());
  session.remote?.getTracks().forEach((track) => track.stop());
  Promise.resolve(session.runtime?.disconnect?.()).catch(() => {});
}

/**
 * Chuẩn hóa đường dẫn ảnh sản phẩm thành URL đầy đủ dựa trên địa chỉ API gốc.
 */
function resolveImageUrl(rawImage) {
  if (typeof rawImage !== "string" || !rawImage) return "";

  try {
    return new URL(rawImage, `${API_BASE}/`).href;
  } catch {
    return "";
  }
}

/**
 * Xác định URL ảnh sản phẩm ưu tiên theo lựa chọn màu hoặc ảnh hợp lệ của sản phẩm.
 */
function resolveProductImageUrl(product, requestedImage, color) {
  // Giữ đúng ảnh người dùng chọn, kể cả ảnh riêng của một màu.
  const productImages = [
    ...(product?.images || []),
    product?.image,
    ...(product?.imageRecords || []).map((record) => record.imageUrl),
  ]
    .map(resolveImageUrl)
    .filter(Boolean);

  const preferred = resolveImageUrl(requestedImage);

  if (preferred && productImages.includes(preferred)) {
    return preferred;
  }

  return (
    selectionImages(product, "", color)
      .map(resolveImageUrl)
      .find(Boolean) || ""
  );
}

/**
 * Component thẻ hiển thị video thử đồ AI đã lưu cùng thời gian tạo và xử lý lỗi phát.
 */
function SavedVideoCard({ item }) {
  const [failed, setFailed] = useState(false);

  return (
    <article className="vto-saved-card">
      <video
        src={item.url}
        controls
        playsInline
        preload="none"
        aria-label="Video thử đồ đã lưu"
        onError={() => setFailed(true)}
      />

      <div className="vto-saved-info">
        <strong>
          {new Date(item.createdAt).toLocaleString("vi-VN")}
        </strong>

        <span>{Math.round(item.duration)} giây · Đã lưu</span>

        {failed && (
          <p role="status">
            Không phát được video. Bấm Tải lại danh sách để lấy
            liên kết mới.
          </p>
        )}
      </div>
    </article>
  );
}

/**
 * Trang thử đồ trực tuyến qua webcam kết nối AI thời gian thực và chế độ chụp ảnh dự phòng.
 */
export default function WebcamTryOnPage() {
  const [params] = useSearchParams();
  const productId = params.get("product");
  const requestedImage = params.get("image") || "";
  const selectedColor = params.get("color") || "";

  const [product, setProduct] = useState(null);
  const [loading, setLoading] = useState(Boolean(productId));
  const [imageFailed, setImageFailed] = useState(false);
  const [phase, setPhase] = useState("idle");
  const [message, setMessage] = useState("");
  const [hasError, setHasError] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [outputReady, setOutputReady] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(SESSION_SECONDS);
  const [activeProvider, setActiveProvider] = useState(null);
  const [snapshotUrl, setSnapshotUrl] = useState("");
  const [snapshotBusy, setSnapshotBusy] = useState(false);

  const video = useTryOnVideo(productId);
  const { startRecording, finishRecording, resetRecording } = video;

  const inputRef = useRef(null);
  const outputRef = useRef(null);
  const sessionRef = useRef(null);

  /**
   * Kết thúc ghi hình, giải phóng phiên thử đồ hiện tại và ngắt nguồn video trên thẻ hiển thị.
   */
  const clearSession = useCallback(() => {
    // Kết thúc ghi trước khi đóng các luồng video.
    finishRecording();

    const previous = sessionRef.current;
    sessionRef.current = null;

    dispose(previous);

    if (inputRef.current) {
      inputRef.current.srcObject = null;
    }

    if (outputRef.current) {
      outputRef.current.srcObject = null;
    }
  }, [finishRecording]);

  useEffect(() => {
    let active = true;

    clearSession();
    setProduct(null);
    setLoading(Boolean(productId));
    setImageFailed(false);
    setPhase("idle");
    setCameraReady(false);
    setOutputReady(false);
    setHasError(false);
    setSecondsLeft(SESSION_SECONDS);
    setActiveProvider(null);
    setSnapshotUrl("");
    setSnapshotBusy(false);

    setMessage(
      productId
        ? "Đang tải trang phục của bạn…"
        : "Hãy chọn một sản phẩm để bắt đầu thử đồ."
    );

    if (productId) {
      productService
        .getProductById(productId)
        .then((result) => {
          if (!active) return;

          if (!result?.data) {
            throw new Error("Không tìm thấy sản phẩm.");
          }

          setProduct(result.data);

          const image = resolveProductImageUrl(
            result.data,
            requestedImage,
            selectedColor
          );

          if (!image) {
            setHasError(true);
            setMessage(
              "Trang phục này chưa có ảnh hợp lệ để thử đồ."
            );
          } else {
            setMessage(
              "Mọi thứ đã sẵn sàng. Bắt đầu để mở camera của bạn."
            );
          }
        })
        .catch((error) => {
          if (!active) return;

          setHasError(true);
          setMessage(
            error.message ||
            "Không tải được sản phẩm. Vui lòng thử lại."
          );
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }

    return () => {
      active = false;
      clearSession();
    };
  }, [productId, requestedImage, selectedColor, clearSession]);

  const imageUrl = resolveProductImageUrl(
    product,
    requestedImage,
    selectedColor
  );

  const productName =
    product?.name || product?.productName || "Trang phục đã chọn";

  const productLink = productId
    ? `/product/${encodeURIComponent(productId)}`
    : "/catalog";

  const busy = phase !== "idle" || snapshotBusy;
  const productReady = !loading && Boolean(imageUrl) && !imageFailed;
  const canStart = productReady && !busy && !video.busy;
  const canSave = phase === "idle" && !snapshotBusy && video.canSave;
  const canCaptureSnapshot =
    productReady &&
    !snapshotBusy &&
    !video.busy &&
    (phase === "idle" || phase === "snapshot" || (phase === "live" && cameraReady));

  const saving = video.status === "uploading";
  const finishing = video.status === "finishing";

  /**
   * Dừng phiên thử đồ, đặt lại trạng thái camera cùng đồng hồ đếm ngược và cập nhật thông báo.
   */
  function stop(
    text = "Đã dừng thử đồ và tắt camera.",
    error = false
  ) {
    clearSession();
    setPhase("idle");
    setCameraReady(false);
    setOutputReady(false);
    setSecondsLeft(SESSION_SECONDS);
    setHasError(error);
    if (error) {
      setActiveProvider(null);
    }
    setMessage(text);
  }

  /**
   * Khởi tạo phiên thử đồ webcam, mở camera, lấy ảnh trang phục và kết nối dịch vụ AI.
   */
  async function start() {
    if (sessionRef.current || !canStart) return;

    resetRecording();
    setSnapshotUrl("");
    setActiveProvider(null);

    const session = {
      abort: new AbortController(),
      cancelled: false,
      streamReceived: false,
      failoverAttempted: false,
      fallbackAvailable: false,
      provider: null,
      runtime: null,
    };

    sessionRef.current = session;

    /**
     * Kiểm tra phiên thử đồ hiện tại còn hiệu lực và chưa bị hủy bỏ.
     */
    const isCurrent = () =>
      sessionRef.current === session && !session.cancelled;

    /**
     * Kết thúc phiên thử đồ hiện tại với thông báo trạng thái nếu phiên vẫn còn hiệu lực.
     */
    const finish = (text, error = false) => {
      if (isCurrent()) stop(text, error);
    };

    /**
     * Gắn luồng media vào phần tử video và chủ động kích hoạt phát trên trình duyệt.
     */
    const attachStream = (element, stream) => {
      if (!element || !isCurrent()) return;

      element.srcObject = stream;

      // Chủ động phát vì autoPlay có thể chưa kích hoạt.
      element.play().catch((error) => {
        if (error.name !== "AbortError") {
          finish(
            "Trình duyệt chưa phát được video. Hãy bấm Bắt đầu để thử lại.",
            true
          );
        }
      });
    };

    /**
     * Bắt đầu đếm ngược thời lượng phiên thử đồ 30 giây và tự động dừng khi hết giờ.
     */
    const startLiveCountdown = () => {
      if (!isCurrent() || session.timer) return;

      const endsAt = Date.now() + SESSION_SECONDS * 1000;
      session.timer = setTimeout(() => {
        finish(
          "Đã hết phiên thử 30 giây. Bạn có thể lưu video vừa ghi."
        );
      }, SESSION_SECONDS * 1000);

      session.countdown = setInterval(() => {
        if (isCurrent()) {
          setSecondsLeft(
            Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
          );
        }
      }, 250);
    };

    /**
     * Đặt lại bộ đếm giới hạn thời gian kết nối để tự ngắt phiên nếu phản hồi quá lâu.
     */
    const resetStartDeadline = (ms) => {
      clearTimeout(session.startTimer);
      session.startTimer = setTimeout(() => {
        finish(
          "Kết nối quá lâu. Camera đã được đóng; bạn có thể thử lại hoặc dùng chế độ chụp ảnh dự phòng.",
          true
        );
      }, ms);
    };

    setPhase("starting");
    setHasError(false);
    setCameraReady(false);
    setOutputReady(false);
    setSecondsLeft(SESSION_SECONDS);
    setMessage("Đang chuẩn bị phiên thử đồ…");

    resetStartDeadline(60_000);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(
          "Hãy mở bằng localhost hoặc HTTPS để sử dụng camera."
        );
      }

      const response = await fetch(imageUrl, {
        signal: session.abort.signal,
      });

      if (!response.ok) {
        throw new Error("Không tải được ảnh sản phẩm.");
      }

      const garment = await response.blob();

      if (!isCurrent()) return;

      if (
        !garment.type.startsWith("image/") ||
        !garment.size ||
        garment.size > 10 * 1024 * 1024
      ) {
        throw new Error(
          "Ảnh sản phẩm phải hợp lệ và nhỏ hơn 10 MB."
        );
      }

      setMessage(
        "Đang mở camera. Hãy cho phép truy cập khi trình duyệt yêu cầu."
      );

      session.camera = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: DECART_REALTIME_MODEL.width,
          height: DECART_REALTIME_MODEL.height,
          frameRate: DECART_REALTIME_MODEL.fps,
        },
      });

      if (!isCurrent()) {
        dispose(session);
        return;
      }

      session.camera.getVideoTracks().forEach((track) => {
        track.addEventListener(
          "ended",
          () => {
            finish(
              "Camera đã ngắt kết nối. Hãy kiểm tra camera rồi thử lại.",
              true
            );
          },
          { once: true }
        );
      });

      attachStream(inputRef.current, session.camera);
      setMessage("Đang kết nối với phòng thử đồ AI…");

      /**
       * Kết nối luồng video tới nhà cung cấp AI được cấp phát và cấu hình dự phòng tự động.
       */
      const connectSessionResponse = async (sessionResponse) => {
        if (!isCurrent()) return;

        session.provider = sessionResponse.provider;
        session.fallbackAvailable = Boolean(sessionResponse.fallbackAvailable);

        /**
         * Nhận luồng video kết quả từ AI, kích hoạt đếm ngược phiên và phát lên khung hiển thị.
         */
        const handleRemoteStream = (stream) => {
          if (!isCurrent()) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }

          session.remote = stream;
          if (!session.streamReceived) {
            session.streamReceived = true;
            clearTimeout(session.startTimer);
            clearTimeout(session.attemptTimer);
            startLiveCountdown();
          }

          setPhase("live");
          setActiveProvider(session.provider);
          setMessage(
            session.provider === "ikawn"
              ? "Đã chuyển sang dịch vụ dự phòng iKawn Mirror. Kết quả AI đang hiển thị ở khung bên phải."
              : "Đã kết nối. Video AI sẽ xuất hiện ở khung bên phải."
          );
          attachStream(outputRef.current, stream);
        };

        /**
         * Chuyển đổi tự động sang dịch vụ dự phòng iKawn Mirror khi phiên Decart gặp sự cố ban đầu.
         */
        const triggerBackup = async (reason) => {
          if (
            !isCurrent() ||
            session.streamReceived ||
            session.failoverAttempted ||
            !session.fallbackAvailable ||
            session.provider !== "decart"
          ) {
            return false;
          }

          session.failoverAttempted = true;
          clearTimeout(session.attemptTimer);
          setPhase("starting");
          setActiveProvider(null);

          const failedRuntime = session.runtime;
          session.runtime = null;
          Promise.resolve(failedRuntime?.disconnect?.()).catch(() => {});

          setMessage(
            `Decart đang gặp sự cố (${reason || "không phản hồi"}). Đang tự động chuyển sang dịch vụ dự phòng iKawn Mirror…`
          );

          try {
            resetStartDeadline(50_000);
            const backupSession = await requestWebcamTryOnSession({
              provider: "ikawn",
              excludeProviders: ["decart"],
              capability: "tryon",
              queue: true,
              idempotencyKey: crypto.randomUUID(),
              signal: session.abort.signal,
            });

            if (!isCurrent()) return true;
            await connectSessionResponse(backupSession);
            return true;
          } catch (backupErr) {
            if (isCurrent()) {
              finish(
                backupErr?.message ||
                  "Cả Decart và dịch vụ dự phòng đều đang gián đoạn. Bạn có thể dùng chế độ chụp ảnh dự phòng bên dưới.",
                true
              );
            }
            return true;
          }
        };

        if (sessionResponse.provider === "decart") {
          if (session.fallbackAvailable) {
            session.attemptTimer = setTimeout(() => {
              triggerBackup("quá thời gian chờ luồng AI");
            }, DECART_HANDSHAKE_TIMEOUT_MS);
          }

          try {
            session.runtime = await connectDecartWebcam({
              cameraStream: session.camera,
              garmentBlob: garment,
              sessionData: sessionResponse.session,
              onRemoteStream: handleRemoteStream,
              /**
               * Xử lý lỗi kết nối Decart bằng cách chuyển sang dịch vụ dự phòng hoặc kết thúc phiên.
               */
              onError: (error) => {
                if (!session.streamReceived && session.fallbackAvailable) {
                  triggerBackup(error?.message || "lỗi kết nối");
                } else {
                  finish(`Lỗi thử đồ: ${error?.message || "Không xác định"}`, true);
                }
              },
              /**
               * Xử lý sự kiện phiên Decart kết thúc sớm để chuyển dự phòng hoặc dừng thử đồ.
               */
              onSessionEnded: () => {
                if (!session.streamReceived && session.fallbackAvailable) {
                  triggerBackup("phiên bị ngắt sớm");
                } else {
                  finish("Phiên thử đồ đã kết thúc.");
                }
              },
              /**
               * Xử lý khi mất kết nối Decart bằng cách chuyển sang dự phòng hoặc đóng phiên thử đồ.
               */
              onDisconnected: () => {
                if (!session.streamReceived && session.fallbackAvailable) {
                  triggerBackup("mất kết nối");
                } else {
                  finish("Kết nối thử đồ đã đóng.");
                }
              },
            });
          } catch (decartErr) {
            if (!isCurrent()) return;
            const handled = await triggerBackup(decartErr?.message);
            if (!handled) throw decartErr;
            return;
          }

          if (!isCurrent()) {
            dispose(session);
            return;
          }

          if (!session.streamReceived) {
            setPhase("live");
            setActiveProvider("decart");
            setMessage("Đã kết nối Decart AI. Đang chờ khung hình đầu tiên…");
          }
          return;
        }

        if (sessionResponse.provider === "ikawn") {
          resetStartDeadline(50_000);
          if (sessionResponse.fallbackUsed) {
            setMessage(
              "Decart đang tạm gián đoạn hoặc hết hạn mức. Đang kết nối qua dịch vụ dự phòng iKawn Mirror…"
            );
          }

          session.runtime = await connectIkawnWebcam({
            cameraStream: session.camera,
            garmentBlob: garment,
            initialSession: sessionResponse.session,
            idempotencyKey: crypto.randomUUID(),
            signal: session.abort.signal,
            onRemoteStream: handleRemoteStream,
            /**
             * Cập nhật thông báo chờ lượt xử lý khi phiên dự phòng iKawn Mirror đang trong hàng đợi.
             */
            onStage: ({ stage }) => {
              if (isCurrent() && !session.streamReceived && stage === "queued") {
                setMessage(
                  "Dịch vụ dự phòng iKawn Mirror đang chờ lượt trống, vui lòng giữ nguyên camera…"
                );
              }
            },
            /**
             * Kết thúc phiên thử đồ và hiển thị thông báo lỗi khi dịch vụ dự phòng iKawn Mirror gặp sự cố.
             */
            onError: (error) => {
              if (isCurrent()) {
                finish(
                  `Lỗi dịch vụ dự phòng iKawn Mirror: ${error?.message || "Không xác định"}`,
                  true
                );
              }
            },
          });

          if (!isCurrent()) {
            dispose(session);
            return;
          }

          if (!session.streamReceived) {
            setPhase("live");
            setActiveProvider("ikawn");
            setMessage(
              "Đã kết nối dịch vụ dự phòng iKawn Mirror. Video AI sẽ xuất hiện ở khung bên phải."
            );
          }
          return;
        }

        throw new Error("Không tìm thấy dịch vụ thử đồ webcam phù hợp.");
      };

      const initialSession = await requestWebcamTryOnSession({
        provider: "auto",
        capability: "tryon",
        queue: true,
        idempotencyKey: crypto.randomUUID(),
        signal: session.abort.signal,
      });

      if (!isCurrent()) return;
      await connectSessionResponse(initialSession);
    } catch (error) {
      if (!isCurrent()) {
        dispose(session);
        return;
      }

      const cameraErrors = {
        NotAllowedError:
          "Bạn cần cho phép sử dụng camera trong trình duyệt.",
        NotFoundError:
          "Không tìm thấy camera. Hãy kiểm tra thiết bị của bạn.",
        NotReadableError:
          "Không mở được camera. Hãy đóng ứng dụng khác đang sử dụng camera.",
      };

      finish(
        cameraErrors[error.name] ||
          error.message ||
          "Không thể bắt đầu thử đồ. Vui lòng thử lại hoặc dùng chế độ chụp ảnh dự phòng.",
        true
      );
    }
  }

  /**
   * Mở camera chế độ dự phòng hoặc chụp khung hình gửi AI ghép trang phục tĩnh.
   */
  async function handleSnapshotFallback() {
    if (!canCaptureSnapshot) return;

    // Nếu chưa mở camera thì mở camera ở chế độ chụp ảnh dự phòng để người dùng canh khung hình.
    if (phase === "idle") {
      resetRecording();
      setSnapshotUrl("");
      setActiveProvider(null);
      setHasError(false);

      const session = {
        abort: new AbortController(),
        cancelled: false,
      };
      sessionRef.current = session;
      /**
       * Kiểm tra phiên camera chụp ảnh dự phòng hiện tại vẫn còn hiệu lực và chưa bị hủy.
       */
      const isCurrent = () => sessionRef.current === session && !session.cancelled;

      setPhase("snapshot");
      setCameraReady(false);
      setOutputReady(false);
      setMessage("Đang mở camera cho chế độ chụp ảnh dự phòng…");

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Hãy mở bằng localhost hoặc HTTPS để sử dụng camera.");
        }

        session.camera = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: "user",
            width: DECART_REALTIME_MODEL.width,
            height: DECART_REALTIME_MODEL.height,
          },
        });

        if (!isCurrent()) {
          dispose(session);
          return;
        }

        if (inputRef.current) {
          inputRef.current.srcObject = session.camera;
          await inputRef.current.play().catch(() => {});
        }
        setMessage("Camera đã sẵn sàng. Bấm Chụp & Thử AI ngay khi bạn đã vào khung hình.");
      } catch (err) {
        if (isCurrent()) {
          stop(
            err?.message || "Không mở được camera để chụp ảnh dự phòng.",
            true
          );
        }
      }
      return;
    }

    // Khi camera đang mở (live hoặc snapshot): chụp 1 khung hình rồi gọi Replicate Photo VTO.
    try {
      const capturedFile = await captureVideoFrameAsFile(inputRef.current);
      clearSession();
      setPhase("idle");
      setCameraReady(false);
      setOutputReady(false);
      setSecondsLeft(SESSION_SECONDS);
      setHasError(false);
      setSnapshotBusy(true);
      setActiveProvider("photo");
      setMessage("Đang ghép trang phục lên khung hình vừa chụp bằng AI dự phòng…");

      const formData = new FormData();
      formData.append("photo", capturedFile);
      if (productId) formData.append("productId", productId);
      if (imageUrl) formData.append("garmentImageUrl", imageUrl);
      formData.append("garmentDescription", productName);
      if (selectedColor) {
        formData.append("color", selectedColor);
        formData.append("selectedColor", selectedColor);
      }

      const response = await tryOnApi.generate(formData);
      const resultUrl = response?.data?.resultImageUrl || response?.resultImageUrl;

      if (!resultUrl) {
        throw new Error(response?.message || "Không nhận được ảnh kết quả từ AI.");
      }

      setSnapshotUrl(resultUrl);
      setHasError(false);
      setMessage("Ghép đồ từ ảnh chụp camera thành công. Bạn có thể tải ảnh kết quả.");
    } catch (err) {
      setHasError(true);
      setMessage(
        err?.message || "Không xử lý được ảnh chụp dự phòng. Vui lòng thử lại."
      );
    } finally {
      setSnapshotBusy(false);
    }
  }

  /**
   * Tạo thẻ liên kết tải xuống ảnh kết quả thử đồ chụp từ camera về thiết bị.
   */
  function handleDownloadSnapshot() {
    if (!snapshotUrl) return;
    const anchor = document.createElement("a");
    anchor.href = snapshotUrl;
    anchor.download = `vestora-webcam-tryon-${Date.now()}.jpg`;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }

  const statusTitle = hasError
    ? "Phiên thử gặp sự cố"
    : snapshotBusy
      ? "Đang xử lý ảnh chụp dự phòng"
      : phase === "starting"
        ? "Đang chuẩn bị phiên thử"
        : phase === "snapshot"
          ? "Chế độ chụp ảnh dự phòng"
          : phase === "live"
            ? "Phiên thử đang diễn ra"
            : snapshotUrl
              ? "Đã hoàn thành thử đồ dự phòng"
              : loading
                ? "Đang tải trang phục"
                : productReady
                  ? "Phòng thử đã sẵn sàng"
                  : "Chọn trang phục để tiếp tục";

  const StatusIcon = hasError
    ? CircleAlert
    : phase === "starting" || loading || snapshotBusy
      ? LoaderCircle
      : phase === "live" || snapshotUrl
        ? Sparkles
        : Info;

  const VideoIcon =
    saving || finishing
      ? LoaderCircle
      : video.status === "saved"
        ? Check
        : video.status === "error"
          ? CircleAlert
          : Film;

  const saveLabel = saving
    ? "Đang lưu…"
    : finishing
      ? "Đang xử lý…"
      : video.status === "saved"
        ? "Đã lưu video"
        : "Lưu video";

  return (
    <div className="vto-page">
      <Navbar />

      <main className="vto-main">
        <nav className="vto-breadcrumb" aria-label="Đường dẫn">
          <Link to={productLink}>
            <ArrowLeft size={15} aria-hidden="true" />
            {productId ? "Quay lại sản phẩm" : "Khám phá trang phục"}
          </Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">Phòng thử đồ AI</span>
        </nav>

        <header className="vto-heading">
          <div>
            <p className="vto-eyebrow">
              <span /> VESTORA VIRTUAL TRY-ON
            </p>
            <h1>
              Thử một phong cách <em>rất riêng bạn.</em>
            </h1>
            <p className="vto-intro">
              Một góc nhìn mới về trang phục yêu thích, ngay trước
              camera của bạn.
            </p>
          </div>

          <span className="vto-session-label">
            <Clock3 size={17} aria-hidden="true" />
            Tối đa 30 giây / phiên
          </span>
        </header>

        <div className="vto-workspace">
          <aside
            className="vto-garment"
            aria-labelledby="vto-garment-title"
          >
            <div className="vto-card-heading">
              <Shirt size={17} aria-hidden="true" />
              <h2 id="vto-garment-title">Trang phục của bạn</h2>
            </div>

            <div
              className={`vto-product-image${loading ? " vto-product-image--loading" : ""
                }`}
            >
              {imageUrl && !imageFailed ? (
                <img
                  src={imageUrl}
                  alt={productName}
                  onError={() => {
                    setImageFailed(true);
                    setHasError(true);
                    setMessage(
                      "Không tải được ảnh trang phục. Hãy tải lại trang hoặc chọn một sản phẩm khác."
                    );
                  }}
                />
              ) : (
                <div className="vto-product-placeholder">
                  <Shirt
                    size={36}
                    strokeWidth={1.2}
                    aria-hidden="true"
                  />
                  <span>
                    {loading
                      ? "Đang tải ảnh…"
                      : "Chưa có ảnh trang phục"}
                  </span>
                </div>
              )}

              {imageUrl && !imageFailed && (
                <span className="vto-selected-badge">
                  <Check size={12} aria-hidden="true" />
                  Đã chọn
                </span>
              )}
            </div>

            <div className="vto-product-info">
              <span className="vto-overline">LỰA CHỌN HIỆN TẠI</span>
              <h3>
                {loading
                  ? "Đang tải trang phục…"
                  : product
                    ? productName
                    : "Chọn trang phục yêu thích"}
              </h3>
              <Link to={productLink} className="vto-product-link">
                {productId
                  ? "Xem chi tiết sản phẩm"
                  : "Khám phá bộ sưu tập"}
                <ArrowUpRight size={16} aria-hidden="true" />
              </Link>
            </div>

            <div className="vto-garment-note">
              <Sparkles size={17} aria-hidden="true" />
              <p>
                Xem trước phong cách, rồi chọn điều khiến bạn tự tin.
              </p>
            </div>
          </aside>

          <section
            className="vto-studio"
            aria-labelledby="vto-studio-title"
          >
            <div className="vto-studio-header">
              <div>
                <span className="vto-overline">KHÔNG GIAN CỦA BẠN</span>
                <h2 id="vto-studio-title">Phòng thử đồ</h2>
              </div>

              <span
                className={`vto-session-state${phase === "live" ? " vto-session-state--live" : ""
                  }`}
              >
                <span />
                {phase === "live"
                  ? "Đang thử đồ"
                  : phase === "starting"
                    ? "Đang chuẩn bị"
                    : "Chưa bắt đầu"}
              </span>
            </div>

            <div className="vto-previews">
              <section
                className="vto-preview"
                aria-labelledby="vto-camera-title"
              >
                <div className="vto-preview-heading">
                  <h3 id="vto-camera-title">
                    <Camera size={16} aria-hidden="true" />
                    Camera của bạn
                  </h3>
                  <span>Góc nhìn gốc</span>
                </div>

                <div
                  className={`vto-video-stage${cameraReady ? " vto-video-stage--playing" : ""
                    }`}
                >
                  <video
                    ref={inputRef}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Video trực tiếp từ camera của bạn"
                    onPlaying={() => {
                      if (
                        sessionRef.current?.camera &&
                        inputRef.current?.srcObject ===
                        sessionRef.current.camera
                      ) {
                        setCameraReady(true);
                      }
                    }}
                  />

                  {!cameraReady && (
                    <div className="vto-empty-state">
                      <div className="vto-empty-icon">
                        <Camera
                          size={27}
                          strokeWidth={1.4}
                          aria-hidden="true"
                        />
                      </div>
                      <h4>
                        {busy ? "Đang mở camera…" : "Xin chào, bạn!"}
                      </h4>
                      <p>
                        {busy
                          ? "Cho phép truy cập camera để tiếp tục."
                          : "Bắt đầu phiên thử để thấy bạn ở đây."}
                      </p>
                      <span className="vto-frame-corner vto-frame-corner--tl" />
                      <span className="vto-frame-corner vto-frame-corner--tr" />
                      <span className="vto-frame-corner vto-frame-corner--bl" />
                      <span className="vto-frame-corner vto-frame-corner--br" />
                    </div>
                  )}

                  {cameraReady && (
                    <span className="vto-video-badge">
                      <span />Camera đang bật
                    </span>
                  )}
                </div>
              </section>

              <section
                className="vto-preview vto-preview--ai"
                aria-labelledby="vto-ai-title"
              >
                <div className="vto-preview-heading">
                  <h3 id="vto-ai-title">
                    <Sparkles size={16} aria-hidden="true" />
                    Diện mạo với AI
                  </h3>
                  <span>Bản xem trước</span>
                </div>

                <div
                  className={`vto-video-stage${outputReady || snapshotUrl ? " vto-video-stage--playing" : ""
                    }`}
                >
                  <video
                    ref={outputRef}
                    autoPlay
                    muted
                    playsInline
                    aria-label="Video kết quả thử trang phục bằng AI"
                    onPlaying={() => {
                      const session = sessionRef.current;

                      if (
                        session &&
                        !session.cancelled &&
                        session.remote &&
                        outputRef.current?.srcObject === session.remote
                      ) {
                        setOutputReady(true);
                        startRecording(session.remote);
                      }
                    }}
                  />

                  {!outputReady && snapshotUrl && (
                    <img
                      src={snapshotUrl}
                      alt={`Kết quả thử ${productName} từ ảnh chụp camera`}
                    />
                  )}

                  {!outputReady && !snapshotUrl && (
                    <div className="vto-empty-state">
                      <div className="vto-empty-icon vto-empty-icon--ai">
                        {busy ? (
                          <LoaderCircle
                            className="vto-spin"
                            size={28}
                            strokeWidth={1.4}
                            aria-hidden="true"
                          />
                        ) : (
                          <Sparkles
                            size={28}
                            strokeWidth={1.4}
                            aria-hidden="true"
                          />
                        )}
                      </div>

                      <h4>
                        {snapshotBusy
                          ? "Đang ghép ảnh chụp dự phòng…"
                          : busy
                            ? "Đang chuẩn bị diện mạo mới…"
                            : "Một phiên bản mới của bạn"}
                      </h4>
                      <p>
                        {snapshotBusy
                          ? "Hệ thống đang xử lý khung hình vừa chụp bằng AI."
                          : busy
                            ? "Video sẽ xuất hiện khi AI trả kết quả."
                            : "Trang phục đã chọn sẽ được thử lên bạn tại đây."}
                      </p>
                      <span className="vto-ai-caption">
                        VESTORA · VIRTUAL TRY-ON
                      </span>
                    </div>
                  )}

                  {(outputReady || snapshotUrl) && (
                    <span className="vto-video-badge">
                      <Sparkles size={12} aria-hidden="true" />
                      {activeProvider
                        ? `Kết quả AI · ${WEBCAM_PROVIDER_LABELS[activeProvider] || activeProvider}`
                        : "Kết quả AI"}
                    </span>
                  )}
                </div>
              </section>
            </div>

            <div className="vto-control-panel">
              <div className="vto-action-row">
                <div className="vto-buttons">
                  <button
                    type="button"
                    className="vto-button vto-button--primary"
                    onClick={start}
                    disabled={!canStart}
                  >
                    {phase === "starting" ? (
                      <LoaderCircle
                        className="vto-spin"
                        size={18}
                        aria-hidden="true"
                      />
                    ) : (
                      <Camera size={18} aria-hidden="true" />
                    )}

                    {phase === "starting"
                      ? "Đang kết nối…"
                      : phase === "live"
                        ? "Đang thử trang phục"
                        : video.canSave
                          ? "Bỏ video và thử lại"
                          : "Bắt đầu thử đồ"}
                  </button>

                  <button
                    type="button"
                    className="vto-button vto-button--secondary"
                    onClick={() => stop()}
                    disabled={phase === "idle"}
                  >
                    <Square size={14} aria-hidden="true" />
                    Dừng
                  </button>

                  <button
                    type="button"
                    className="vto-button vto-button--secondary"
                    onClick={video.saveVideo}
                    disabled={!canSave}
                  >
                    {saving || finishing ? (
                      <LoaderCircle
                        className="vto-spin"
                        size={16}
                        aria-hidden="true"
                      />
                    ) : video.status === "saved" ? (
                      <Check size={16} aria-hidden="true" />
                    ) : (
                      <Upload size={16} aria-hidden="true" />
                    )}
                    {saveLabel}
                  </button>

                  {(hasError || phase === "snapshot" || snapshotBusy) && (
                    <button
                      type="button"
                      className="vto-button vto-button--secondary"
                      onClick={handleSnapshotFallback}
                      disabled={!canCaptureSnapshot}
                    >
                      {snapshotBusy ? (
                        <LoaderCircle
                          className="vto-spin"
                          size={16}
                          aria-hidden="true"
                        />
                      ) : (
                        <Camera size={16} aria-hidden="true" />
                      )}
                      {phase === "snapshot"
                        ? "Chụp & Thử AI ngay"
                        : snapshotBusy
                          ? "Đang ghép ảnh…"
                          : "Chụp ảnh dự phòng"}
                    </button>
                  )}

                  {snapshotUrl && !outputReady && (
                    <button
                      type="button"
                      className="vto-button vto-button--secondary"
                      onClick={handleDownloadSnapshot}
                    >
                      <Download size={16} aria-hidden="true" />
                      Tải ảnh kết quả
                    </button>
                  )}
                </div>

                <div className="vto-time">
                  <Clock3 size={16} aria-hidden="true" />
                  <span>
                    {phase === "live" ? (
                      <>
                        <strong>{secondsLeft}s</strong> còn lại
                      </>
                    ) : (
                      "30 giây khám phá"
                    )}
                  </span>
                </div>
              </div>

              <div
                className={`vto-status${hasError ? " vto-status--error" : ""
                  }`}
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                <StatusIcon
                  className={
                    phase === "starting" || loading || snapshotBusy ? "vto-spin" : ""
                  }
                  size={19}
                  aria-hidden="true"
                />
                <div>
                  <strong>{statusTitle}</strong>
                  <p>
                    {phase === "live" && outputReady
                      ? `Kết quả AI đang hiển thị${activeProvider ? ` (${WEBCAM_PROVIDER_LABELS[activeProvider] || activeProvider})` : ""}. Bấm Dừng khi bạn muốn kết thúc.`
                      : message}
                  </p>
                </div>
              </div>

              {video.notice && (
                <div
                  className={`vto-recording-note${video.status === "error"
                    ? " vto-recording-note--error"
                    : ""
                    }`}
                  role="status"
                >
                  <VideoIcon
                    size={16}
                    className={saving || finishing ? "vto-spin" : ""}
                    aria-hidden="true"
                  />
                  <p>{video.notice}</p>
                </div>
              )}

              <p className="vto-disclosure">
                <Info size={15} aria-hidden="true" />
                <span>
                  Khi bấm bắt đầu, video camera và ảnh trang phục được
                  gửi tới dịch vụ thử đồ AI (ưu tiên Decart AI và tự động
                  chuyển sang dịch vụ dự phòng iKawn Mirror nếu gặp sự cố
                  hoặc hết hạn mức). Video kết quả được ghi tạm trong trình
                  duyệt và chỉ tải lên Cloudinary khi bạn bấm Lưu video. Kết
                  quả chỉ tham khảo ngoại hình, không xác nhận độ vừa vặn.
                </span>
              </p>
            </div>
          </section>
        </div>

        <section
          className="vto-video-library"
          aria-labelledby="vto-library-title"
        >
          <div className="vto-library-heading">
            <div>
              <span className="vto-overline">
                LƯU GIỮ DIỆN MẠO YÊU THÍCH
              </span>
              <h2 id="vto-library-title">Video thử đồ đã lưu</h2>
              <p>Các video gần nhất của bạn với trang phục này.</p>
            </div>

            <button
              type="button"
              className="vto-button vto-button--secondary"
              onClick={video.refreshVideos}
              disabled={!productId || video.busy}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Tải lại danh sách
            </button>
          </div>

          {video.historyError && (
            <p className="vto-library-error" role="status">
              {video.historyError}
            </p>
          )}

          {!video.historyError && video.videos.length === 0 && (
            <div className="vto-library-empty">
              <Film
                size={25}
                strokeWidth={1.4}
                aria-hidden="true"
              />
              <p>
                Chưa có video đã lưu. Kết thúc phiên thử rồi bấm
                Lưu video để giữ lại diện mạo bạn thích.
              </p>
            </div>
          )}

          <div className="vto-saved-grid">
            {video.videos.map((item) => (
              <SavedVideoCard
                key={`${item.id}:${item.url}`}
                item={item}
              />
            ))}
          </div>
        </section>

        <section className="vto-tips" aria-labelledby="vto-tips-title">
          <div className="vto-tips-intro">
            <span className="vto-overline">MỘT CHÚT CHUẨN BỊ</span>
            <h2 id="vto-tips-title">Để lên hình đẹp hơn</h2>
          </div>

          <div className="vto-tip">
            <span>
              <Sun size={20} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <h3>Ánh sáng tự nhiên</h3>
              <p>Đứng ở nơi đủ sáng, tránh ngược sáng.</p>
            </div>
          </div>

          <div className="vto-tip">
            <span>
              <Move size={20} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <h3>Giữ khoảng cách vừa đủ</h3>
              <p>Để vùng cơ thể cần thử nằm trong khung hình.</p>
            </div>
          </div>

          <div className="vto-tip">
            <span>
              <Shirt size={20} strokeWidth={1.5} aria-hidden="true" />
            </span>
            <div>
              <h3>Trang phục gọn gàng</h3>
              <p>Ưu tiên đồ đơn giản, ít che khuất cơ thể.</p>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}