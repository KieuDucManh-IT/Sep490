import React, { useState } from "react";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { GoogleLogin } from "@react-oauth/google";

import AuthLayout from "../../components/AuthLayout";
import { useAuth } from "../../context/AuthContext";

/**
 * Ánh xạ vai trò người dùng sang đường dẫn trang chủ mặc định tương ứng trong hệ thống.
 */
function getHome(role) {
  const normalized = (role || "").toLowerCase().replace(/[\s_-]/g, "");
  if (normalized === "admin") return "/admin/accounts";
  if (normalized === "operationstaff" || normalized === "ops") return "/ops/shops";
  if (normalized === "shopowner" || normalized === "owner") return "/owner/dashboard";
  if (normalized === "branchmanager") return "/branch/dashboard";
  if (normalized === "warehousestaff") return "/warehousestaff/inbound-receipts";
  if (normalized === "warehousemanager") return "/warehousemanager";
  if (normalized === "shipper") return "/shipper/shipments";

  return "/";
}

/**
 * Trang đăng nhập hỗ trợ xác thực bằng email, mật khẩu hoặc Google OAuth và điều hướng theo vai trò.
 */
export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();

  const { user, loading, login, loginGoogle } = useAuth();

  const [formData, setFormData] = useState({
    email: "",
    password: "",
  });

  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState({});

  /**
   * Cập nhật giá trị trường đăng nhập vào state và xóa lỗi của trường đó cùng lỗi máy chủ.
   */
  const handleChange = (event) => {
    const { name, value } = event.target;

    setFormData((previous) => ({
      ...previous,
      [name]: value,
    }));

    setErrors((previous) => ({
      ...previous,
      [name]: "",
      server: "",
    }));
  };

  /**
   * Kiểm tra email và mật khẩu, gọi API đăng nhập rồi điều hướng tới trang đích phù hợp với vai trò.
   */
  const handleSubmit = async (event) => {
    event.preventDefault();

    if (submitting) return;

    const nextErrors = {};
    const email = formData.email.trim();

    if (!email) {
      nextErrors.email = "Vui lòng nhập email";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      nextErrors.email = "Email không đúng định dạng";
    }

    if (!formData.password) {
      nextErrors.password = "Vui lòng nhập mật khẩu";
    }

    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);

    try {
      const loggedInUser = await login(
        email,
        formData.password
      );

      const from = location.state?.from;
      const rawRole = (loggedInUser?.role || loggedInUser?.Role || "").toLowerCase().replace(/[\s_-]/g, "");

      const destination = (rawRole === "admin")
        ? "/admin/accounts"
        : (rawRole === "shipper")
          ? "/shipper/shipments"
          : (typeof from === "string" &&
            from.startsWith("/") &&
            !from.startsWith("//") &&
            from !== "/login" &&
            from !== "/"
          ? from
          : getHome(loggedInUser.role));

      navigate(destination, { replace: true });
    } catch (error) {
      setErrors({
        server: error.message || "Đăng nhập thất bại",
      });
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Xác thực credential trả về từ Google, đăng nhập tài khoản và điều hướng tới trang quản trị hoặc điều phối kho.
   */
  const handleGoogleSuccess = async (response) => {
    if (submitting) return;

    setErrors({});

    if (!response.credential) {
      setErrors({
        server: "Không nhận được thông tin đăng nhập từ Google",
      });
      return;
    }

    setSubmitting(true);

    try {
      const loggedUser = await loginGoogle(response.credential);
      const home = getHome(loggedUser?.role || loggedUser?.Role);
      const from = location.state?.from;
      const returnToDispatch = home === '/warehousemanager' && typeof from === 'string'
        && from.startsWith('/warehousemanager/consolidation-dispatch?');
      navigate(returnToDispatch ? from : home, { replace: true });
    } catch (error) {
      setErrors({
        server:
          error.message ||
          "Đăng nhập Google thất bại. Vui lòng thử lại",
      });
    } finally {
      setSubmitting(false);
    }
  };

  /**
   * Cập nhật thông báo lỗi máy chủ khi quá trình đăng nhập bằng Google thất bại.
   */
  const handleGoogleError = () => {
    setErrors({
      server: "Không thể đăng nhập Google. Vui lòng thử lại",
    });
  };

  if (loading) {
    return <p style={{ padding: 24 }}>Đang tải...</p>;
  }

  if (user && !submitting) {
    return <Navigate to={getHome(user.role || user.Role)} replace />;
  }

  return (
    <AuthLayout
      badgeText="TRẢI NGHIỆM ĐẮC QUYỀN"
      titleQuote="Thời trang cao cấp không chỉ là trang phục, đó là nghệ thuật thể hiện bản ngã."
      quoteAuthor="Vestora Tailoring Art"
    >
      <style>{`
        .vestora-login {
          width: 100%;
          max-width: 430px;
          margin: 0 auto;
          padding: 28px 8px;
          color: #28251f;
          box-sizing: border-box;
        }

        .vestora-login * {
          box-sizing: border-box;
        }

        .vestora-login .login-eyebrow {
          color: #96723d;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 3px;
          margin-bottom: 20px;
        }

        .vestora-login h1 {
          font-family: Georgia, serif;
          font-size: 40px;
          font-weight: 400;
          margin: 0 0 14px;
        }

        .vestora-login .login-subtitle {
          color: #827c72;
          font-size: 14px;
          line-height: 1.8;
        }

        .vestora-login .login-form {
          display: flex;
          flex-direction: column;
          gap: 22px;
          margin-top: 30px;
        }

        .vestora-login .login-label {
          display: block;
          margin-bottom: 10px;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: 1px;
        }

        .vestora-login .login-input-box {
          display: flex;
          align-items: center;
          min-height: 54px;
          padding: 0 14px;
          border: 1px solid #e5dfd5;
          border-radius: 10px;
          background: #fcfbf8;
        }

        .vestora-login .login-input-box:focus-within {
          border-color: #96723d;
          box-shadow: 0 0 0 3px rgba(150,114,61,.1);
        }

        .vestora-login .login-input-box.has-error {
          border-color: #b54747;
        }

        .vestora-login .login-input {
          width: 100%;
          min-width: 0;
          height: 52px;
          border: 0;
          outline: 0;
          background: transparent;
          font-size: 14px;
          color: #28251f;
        }

        .vestora-login .login-toggle {
          border: 0;
          background: transparent;
          color: #96723d;
          cursor: pointer;
          white-space: nowrap;
          padding: 8px;
        }

        .vestora-login .login-error {
          color: #b54747;
          font-size: 13px;
          line-height: 1.6;
          margin: 7px 0 0;
        }

        .vestora-login .login-server-error {
          background: #fff1f0;
          border: 1px solid #f2c6c3;
          padding: 12px;
          border-radius: 8px;
        }

        .vestora-login .login-link {
          color: #96723d;
          text-decoration: none;
          font-size: 13px;
        }

        .vestora-login .login-options {
          text-align: right;
        }

        .vestora-login .login-submit {
          width: 100%;
          min-height: 52px;
          border: 0;
          border-radius: 10px;
          background: #96723d;
          color: white;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: 1px;
          cursor: pointer;
        }

        .vestora-login button:disabled {
          opacity: .65;
          cursor: not-allowed;
        }

        .vestora-login .login-footer {
          margin-top: 28px;
          padding-top: 22px;
          border-top: 1px solid #ece7de;
          text-align: center;
          color: #827c72;
          font-size: 13px;
        }

        .vestora-login .google-login-section {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  width: 100%;
  margin-top: 24px;
}

.vestora-login .login-divider {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  color: #827c72;
  font-size: 13px;
}

.vestora-login .login-divider::before,
.vestora-login .login-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: #ece7de;
}

.vestora-login .login-divider span {
  white-space: nowrap;
}

.vestora-login .google-login-status {
  margin: 0;
  color: #827c72;
  font-size: 13px;
}
      `}</style>

      <div className="vestora-login">
        <div className="login-eyebrow">
          WELCOME TO VESTORA
        </div>

        <h1>Chào mừng trở lại.</h1>

        <p className="login-subtitle">
          Đăng nhập để tiếp tục trải nghiệm cùng Vestora.
        </p>

        <form
          className="login-form"
          onSubmit={handleSubmit}
          noValidate
        >
          {errors.server && (
            <div
              className="login-error login-server-error"
              role="alert"
            >
              {errors.server}
            </div>
          )}

          <div>
            <label
              htmlFor="email"
              className="login-label"
            >
              ĐỊA CHỈ EMAIL
            </label>

            <div
              className={`login-input-box ${errors.email ? "has-error" : ""
                }`}
            >
              <input
                id="email"
                name="email"
                type="email"
                className="login-input"
                autoComplete="email"
                placeholder="example@domain.com"
                value={formData.email}
                onChange={handleChange}
                disabled={submitting}
                aria-invalid={Boolean(errors.email)}
                aria-describedby={
                  errors.email ? "email-error" : undefined
                }
              />
            </div>

            {errors.email && (
              <p
                id="email-error"
                className="login-error"
                role="alert"
              >
                {errors.email}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="password"
              className="login-label"
            >
              MẬT KHẨU
            </label>

            <div
              className={`login-input-box ${errors.password ? "has-error" : ""
                }`}
            >
              <input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                className="login-input"
                autoComplete="current-password"
                placeholder="Nhập mật khẩu"
                value={formData.password}
                onChange={handleChange}
                disabled={submitting}
                aria-invalid={Boolean(errors.password)}
                aria-describedby={
                  errors.password
                    ? "password-error"
                    : undefined
                }
              />

              <button
                type="button"
                className="login-toggle"
                onClick={() =>
                  setShowPassword((previous) => !previous)
                }
                aria-pressed={showPassword}
                aria-label={
                  showPassword
                    ? "Ẩn mật khẩu"
                    : "Hiện mật khẩu"
                }
              >
                {showPassword ? "Ẩn" : "Hiện"}
              </button>
            </div>

            {errors.password && (
              <p
                id="password-error"
                className="login-error"
                role="alert"
              >
                {errors.password}
              </p>
            )}
          </div>

          <div className="login-options">
            <Link
              to="/forgot-password"
              className="login-link"
            >
              Quên mật khẩu?
            </Link>
          </div>

          <button
            type="submit"
            className="login-submit"
            disabled={submitting}
          >
            {submitting
              ? "ĐANG ĐĂNG NHẬP..."
              : "ĐĂNG NHẬP"}
          </button>
        </form>

        <div className="google-login-section">
          <div className="login-divider">
            <span>Hoặc đăng nhập bằng</span>
          </div>

          {submitting && (
            <p className="google-login-status" role="status">
              Đang xử lý đăng nhập...
            </p>
          )}

          <div style={submitting ? { display: "none" } : undefined}>
            <GoogleLogin
              onSuccess={handleGoogleSuccess}
              onError={handleGoogleError}
              theme="outline"
              size="large"
              text="signin_with"
              shape="pill"
              locale="vi"
              auto_select={false}
              use_fedcm_for_button={true}
            />
          </div>
        </div>

        <div className="login-footer">
          Chưa có tài khoản?{" "}
          <Link to="/register" className="login-link">
            Đăng ký ngay
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
}
