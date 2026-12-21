import nodemailer from "nodemailer";

const HTTP_TIMEOUT_MS = 15000;
let transporter;

/**
 * Phân tích và xác thực tên cùng địa chỉ email người gửi từ biến môi trường
 */
function resolveSender() {
  const raw = (
    process.env.EMAIL_FROM ||
    process.env.SMTP_FROM ||
    process.env.SMTP_USER ||
    ""
  ).trim();

  if (!raw) {
    throw new Error("Chưa cấu hình EMAIL_FROM hoặc SMTP_FROM/SMTP_USER");
  }

  const match = raw.match(/^(.*?)<([^<>]+)>$/);
  if (match) {
    return {
      name: match[1].trim().replace(/^["']|["']$/g, "") || "VESTORA",
      email: match[2].trim(),
    };
  }

  return { name: "VESTORA", email: raw };
}

/**
 * Gửi yêu cầu HTTP POST JSON tới API dịch vụ email kèm giới hạn thời gian chờ
 */
async function postEmailJson(url, headers, payload, errorCode, providerName) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.message || `${providerName} lỗi HTTP ${response.status}`);
      error.code = errorCode;
      error.responseCode = response.status;
      throw error;
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gửi email qua API HTTPS của Brevo kèm thông tin người gửi và nội dung text hoặc HTML
 */
async function sendViaBrevo(to, subject, text, html) {
  const sender = resolveSender();
  const data = await postEmailJson(
    "https://api.brevo.com/v3/smtp/email",
    {
      accept: "application/json",
      "content-type": "application/json",
      "api-key": process.env.BREVO_API_KEY.trim(),
    },
    {
      sender,
      to: [{ email: to }],
      subject,
      textContent: text,
      ...(html ? { htmlContent: html } : {}),
    },
    "BREVO_API_ERROR",
    "Brevo"
  );

  console.log("Brevo đã chấp nhận email:", data.messageId || to);
  return { messageId: data.messageId || null, accepted: [to] };
}

/**
 * Gửi email qua API HTTPS của Resend kèm thông tin người gửi và nội dung text hoặc HTML
 */
async function sendViaResend(to, subject, text, html) {
  const sender = resolveSender();
  const data = await postEmailJson(
    "https://api.resend.com/emails",
    {
      Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
      "Content-Type": "application/json",
    },
    {
      from: `${sender.name} <${sender.email}>`,
      to: [to],
      subject,
      text,
      ...(html ? { html } : {}),
    },
    "RESEND_API_ERROR",
    "Resend"
  );

  console.log("Resend đã chấp nhận email:", data.id || to);
  return { messageId: data.id || null, accepted: [to] };
}

/**
 * Khởi tạo và tái sử dụng transporter Nodemailer từ cấu hình SMTP trong biến môi trường
 */
function getTransporter() {
  if (transporter) return transporter;

  const required = ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"];

  for (const key of required) {
    if (!process.env[key]?.trim()) {
      throw new Error(`Chưa cấu hình ${key} trong .env`);
    }
  }

  const port = Number(process.env.SMTP_PORT || 465);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT không hợp lệ");
  }

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST.trim(),
    port,
    secure: port === 465,
    auth: {
      user: process.env.SMTP_USER.trim(),
      pass: process.env.SMTP_PASS,
    },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  return transporter;
}

/**
 * Kiểm tra cấu hình người gửi email API hoặc xác thực kết nối máy chủ SMTP
 */
export async function verifyEmailConnection() {
  if (process.env.BREVO_API_KEY?.trim()) {
    resolveSender();
    console.log("Email API: sẵn sàng gửi qua HTTPS (Brevo)");
    return;
  }
  if (process.env.RESEND_API_KEY?.trim()) {
    resolveSender();
    console.log("Email API: sẵn sàng gửi qua HTTPS (Resend)");
    return;
  }
  await getTransporter().verify();
  console.log("SMTP: kết nối và xác thực thành công");
}

/**
 * Gửi email qua Brevo, Resend hoặc SMTP tùy biến môi trường và kiểm tra người nhận được chấp nhận
 */
export async function sendEmail(to, subject, text, html) {
  if (process.env.BREVO_API_KEY?.trim()) {
    return sendViaBrevo(to, subject, text, html);
  }

  if (process.env.RESEND_API_KEY?.trim()) {
    return sendViaResend(to, subject, text, html);
  }

  const sender = resolveSender();
  const mailOptions = {
    from: {
      name: sender.name,
      address: sender.email,
    },
    to,
    subject,
    text,
  };

  if (html) {
    mailOptions.html = html;
  }

  const info = await getTransporter().sendMail(mailOptions);

  if (!info.accepted?.length || info.rejected?.length) {
    const error = new Error("SMTP không chấp nhận người nhận");
    error.code = "RECIPIENT_REJECTED";
    throw error;
  }

  console.log("SMTP đã chấp nhận email:", info.messageId);

  return info;
}
