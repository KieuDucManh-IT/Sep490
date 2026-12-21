import crypto from "node:crypto";

/**
 * Tạo và ném lỗi kèm mã trạng thái HTTP tương ứng cho nghiệp vụ bảo mật ví
 */
export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * Đọc khóa bảo mật ví dạng 64 ký tự hex từ biến môi trường và chuyển thành Buffer
 */
function readKey(name) {
  const value = process.env[name];

  if (!/^[a-fA-F0-9]{64}$/.test(value || "")) {
    throw new Error(`${name} phải gồm 64 ký tự hex`);
  }

  return Buffer.from(value, "hex");
}

/**
 * Kiểm tra tính hợp lệ của các khóa mã hóa và bí mật OTP ví trong biến môi trường
 */
export function checkWalletKeys() {
  readKey("WALLET_ENCRYPTION_KEY");
  readKey("WALLET_OTP_SECRET");
}

// AAD ràng buộc dữ liệu mã hóa với đúng Ví và đúng trường dữ liệu.
export function encryptValue(value, aad) {
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    readKey("WALLET_ENCRYPTION_KEY"),
    iv
  );

  cipher.setAAD(Buffer.from(aad));

  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), "utf8"),
    cipher.final(),
  ]);

  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

/**
 * Giải mã dữ liệu ví được mã hóa AES-256-GCM kèm AAD và parse về giá trị JSON ban đầu
 */
export function decryptValue(value, aad) {
  if (typeof value !== "string") {
    throw new Error("Thiếu dữ liệu Ví đã mã hóa");
  }

  const [version, iv, tag, encrypted] = value.split(".");

  if (version !== "v1" || !iv || !tag || !encrypted) {
    throw new Error("Dữ liệu mã hóa Ví không hợp lệ");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    readKey("WALLET_ENCRYPTION_KEY"),
    Buffer.from(iv, "base64url")
  );

  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encrypted, "base64url")),
    decipher.final(),
  ]);

  return JSON.parse(decrypted.toString("utf8"));
}

/**
 * Sinh ngẫu nhiên mã OTP gồm 6 chữ số phục vụ xác thực thao tác ví
 */
export function newOTP() {
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * Tạo chuỗi băm HMAC-SHA256 cho mã OTP gắn theo ngữ cảnh thao tác ví
 */
export function hashOTP(context, otp) {
  return crypto
    .createHmac("sha256", readKey("WALLET_OTP_SECRET"))
    .update(`${context}:${otp}`)
    .digest("hex");
}

/**
 * So sánh an toàn thời gian cố định giữa mã OTP người dùng nhập và chuỗi băm đã lưu
 */
export function matchesOTP(context, otp, storedHash) {
  if (!/^\d{6}$/.test(String(otp))) return false;
  if (!/^[a-f0-9]{64}$/i.test(storedHash || "")) return false;

  return crypto.timingSafeEqual(
    Buffer.from(hashOTP(context, otp), "hex"),
    Buffer.from(storedHash, "hex")
  );
}

/**
 * Kiểm tra số tiền giao dịch ví là số nguyên an toàn trong khoảng từ 10.000đ đến 20.000.000đ
 */
export function validateAmount(amount) {
  if (
    typeof amount !== "number" ||
    !Number.isSafeInteger(amount) ||
    amount < 10000 ||
    amount > 20000000
  ) {
    fail(400, "Số tiền phải là số nguyên từ 10.000đ đến 20.000.000đ");
  }

  return amount;
}

/**
 * Kiểm tra mật khẩu ví từ 8 ký tự, tối đa 72 byte, đủ loại ký tự và không chứa khoảng trắng
 */
export function validateWalletPassword(password) {
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    Buffer.byteLength(password, "utf8") > 72 ||
    !/[a-z]/.test(password) ||
    !/[A-Z]/.test(password) ||
    !/\d/.test(password) ||
    !/[^A-Za-z0-9\s]/.test(password) ||
    /\s/.test(password)
  ) {
    fail(
      400,
      "Mật khẩu Ví cần ít nhất 8 ký tự, có chữ hoa, chữ thường, số, ký tự đặc biệt và không có khoảng trắng"
    );
  }
}

/**
 * Che bớt phần tên tài khoản của địa chỉ email trước khi hiển thị cho người dùng
 */
export function maskEmail(email) {
  const [name, domain] = String(email).split("@");
  return `${name.slice(0, 2)}***@${domain}`;
}