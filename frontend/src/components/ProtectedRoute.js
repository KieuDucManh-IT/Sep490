import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

/**
 * ProtectedRoute - Enforce authentication and role-based access control (RBAC)
 * @param {React.ReactNode} children - Component to render if authorized
 * @param {Array<string>} allowedRoles - Optional list of authorized roles (e.g. ['SHOP_OWNER', 'OWNER'])
 */
export default function ProtectedRoute({ children, allowedRoles = [], allowAdmin = true }) {
  const location = useLocation();

  const {
    user,
    loading,
    authError,
    refreshUser,
  } = useAuth();

  if (loading) {
    return <p style={{ padding: 24, textAlign: 'center', color: '#64748B' }}>Đang kiểm tra quyền truy cập...</p>;
  }

  if (!user && authError) {
    return (
      <div style={{ padding: 24 }} role="alert">
        <p>{authError}</p>
        <button type="button" onClick={refreshUser}>
          Thử lại
        </button>
      </div>
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname }}
      />
    );
  }

  let rawRole = String(user.Role || user.role || "").trim().toUpperCase();
  if (rawRole === "SHOPOWNER" || rawRole === "SHOP-OWNER") {
    rawRole = "SHOP_OWNER";
  } else if (rawRole === "BRANCHMANAGER" || rawRole === "BRANCH-MANAGER") {
    rawRole = "BRANCH_MANAGER";
  }
  const normalizedAllowed = (allowedRoles || []).map((r) => {
    const clean = String(r).trim().toUpperCase();
    if (clean === "SHOPOWNER" || clean === "SHOP-OWNER") return "SHOP_OWNER";
    if (clean === "BRANCHMANAGER" || clean === "BRANCH-MANAGER") return "BRANCH_MANAGER";
    return clean;
  });

  // Shipper chỉ sử dụng cổng /shipper/shipments, tự động chuyển hướng nếu truy cập các trang khách hàng/quản lý.
  if (rawRole === "SHIPPER" && !normalizedAllowed.includes("SHIPPER")) {
    return <Navigate to="/shipper/shipments" replace />;
  }

  if (normalizedAllowed.length > 0) {
    const hasPermission = (allowAdmin && rawRole === "ADMIN") || normalizedAllowed.includes(rawRole);

    if (!hasPermission) {
      if (rawRole === "ADMIN") {
        return <Navigate to="/admin/accounts" replace />;
      }
      if (rawRole === "BRANCH_MANAGER") {
        return <Navigate to="/branch/dashboard" replace />;
      }
      if (rawRole === "WAREHOUSE_MANAGER" || rawRole === "WAREHOUSE_STAFF") {
        return <Navigate to="/warehousemanager" replace />;
      }
      if (rawRole === "SHOP_OWNER" || rawRole === "OWNER") {
        return <Navigate to="/owner/dashboard" replace />;
      }
      if (rawRole === "SHIPPER") {
        return <Navigate to="/shipper/shipments" replace />;
      }

      return <Navigate to="/" replace />;
    }
  }

  return children;
}
