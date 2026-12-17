import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import {
  loginApi,
  loginGoogleApi,
  getMeApi,
  logoutApi,
  updateAvatarApi,
  updateProfileApi,
} from "../services/authApi";
import { disconnectSocket } from "../services/socket";
import { useWishlistStore } from "../stores/useWishlistStore";

const TOKEN_STORAGE_KEY = "token";

function persistAuthToken(token) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    }
  } catch {
    // Authentication still relies on cookies if storage is unavailable.
  }
}

function clearAuthToken() {
  try {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

export const AuthContext = createContext(null);

function syncBranchCacheSession(user) {
  const id = user?._id || user?.id;
  const role = String(user?.Role || user?.role || '').trim().toLowerCase().replace(/[\s_-]/g, '');
  const sessionKey = id ? `${id}:${role}` : '';
  try {
    // Clear legacy/unowned cache before authenticated pages read their initial state.
    if (!sessionKey || localStorage.getItem('vestora_branch_cache_session') !== sessionKey) {
      for (const key of ['vestora_active_branch_id', 'vestora_branch_cache', 'vestora_managed_branches_cache']) {
        localStorage.removeItem(key);
      }
    }
    if (sessionKey) localStorage.setItem('vestora_branch_cache_session', sessionKey);
    else localStorage.removeItem('vestora_branch_cache_session');
  } catch {
    // Authentication still works when browser storage is unavailable.
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState("");
  const sessionUserId = user?._id || user?.id || null;
  const setSessionUser = useCallback((nextUser) => {
    syncBranchCacheSession(nextUser);
    setUser(nextUser);
  }, []);

  useEffect(() => {
    if (!loading) useWishlistStore.getState().setSession(sessionUserId);
  }, [loading, sessionUserId]);

  // Khôi phục tài khoản từ cookie.
  const refreshUser = useCallback(async () => {
    try {
      const data = await getMeApi();

      setSessionUser(data.user);
      setAuthError("");
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        clearAuthToken();
        disconnectSocket();
        setSessionUser(null);
        setAuthError("");
      } else {
        setAuthError(
          error.message || "Không thể kết nối đến server"
        );
      }
    } finally {
      setLoading(false);
    }
  }, [setSessionUser]);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  // Đăng nhập bằng email và mật khẩu.
  const login = async (email, password) => {
    const data = await loginApi(email, password);

    persistAuthToken(data.token);
    disconnectSocket();
    setSessionUser(data.user);
    setAuthError("");

    return data.user;
  };

  // Đăng nhập bằng Google.
  const loginGoogle = async (credential) => {
    if (!credential) {
      throw new Error(
        "Không nhận được thông tin đăng nhập từ Google"
      );
    }

    const data = await loginGoogleApi(credential);

    persistAuthToken(data.token);
    disconnectSocket();
    setSessionUser(data.user);
    setAuthError("");

    return data.user;
  };

  // Cập nhật ảnh đại diện.
  const updateAvatar = async (file) => {
    if (!file) {
      throw new Error("Vui lòng chọn ảnh đại diện");
    }

    const data = await updateAvatarApi(file);

    setSessionUser(data.user);
    setAuthError("");

    return data;
  };

  // Cập nhật họ tên, số điện thoại và địa chỉ.
  // Hàm này phải nằm BÊN TRONG AuthProvider.
  const updateProfile = async (payload) => {
    const data = await updateProfileApi(payload);

    setSessionUser(data.user);
    setAuthError("");

    // UserProfilePage cần cả data.user và data.message.
    return data;
  };

  // Đăng xuất.
  const logout = async () => {
    try {
      await logoutApi();
    } finally {
      clearAuthToken();
      disconnectSocket();
      setSessionUser(null);
      setAuthError("");
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        authError,
        login,
        loginGoogle,
        logout,
        refreshUser,
        updateAvatar,
        updateProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error(
      "useAuth phải được sử dụng bên trong AuthProvider"
    );
  }

  return context;
}
