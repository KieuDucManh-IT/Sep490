import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const nameRegex =
  /^[A-Za-zÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝĂĐĨŨƠƯàáâãèéêìíòóôõùúýăđĩũơưẠ-ỹ ]+$/u;

const punctuationRegex = /[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/;

const informationSchema = new mongoose.Schema(
  {
    Phone: {
      type: String,
      trim: true,
      default: "",
    },

    // Địa chỉ đầy đủ để những giao diện hiện có tiếp tục hiển thị.
    Address: {
      type: String,
      trim: true,
      default: "",
    },

    ProvinceCode: {
      type: String,
      default: "",
    },

    ProvinceName: {
      type: String,
      default: "",
    },

    DistrictCode: {
      type: String,
      default: "",
    },

    DistrictName: {
      type: String,
      default: "",
    },

    WardCode: {
      type: String,
      default: "",
    },

    WardName: {
      type: String,
      default: "",
    },

    AddressDetail: {
      type: String,
      trim: true,
      default: "",
      maxlength: 200,
    },

    DateOfBirth: {
      type: String,
      trim: true,
      default: "",
    },

    Gender: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { _id: false },
);

const lockRecordSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ["LOCK", "UNLOCK"],
      required: true,
      default: "LOCK",
    },
    reason: {
      type: String,
      trim: true,
      default: "",
    },
    performedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    performedByName: {
      type: String,
      default: "Quản trị viên",
    },
    performedByEmail: {
      type: String,
      default: "",
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true },
);

/**
 * Xóa trường PasswordHash khỏi kết quả đối tượng người dùng trước khi trả ra
 */
function hidePassword(doc, result) {
  delete result.PasswordHash;
  return result;
}

const userSchema = new mongoose.Schema(
  {
    Email: {
      type: String,
      required: [true, "Email không được để trống"],
      unique: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Email không đúng định dạng"],
    },

    PasswordHash: {
      type: String,
      select: false,

      /**
       * Bắt buộc phải có PasswordHash khi người dùng đăng ký bằng phương thức local
       */
      required: function () {
        return this.AuthProvider === "local";
      },

      match: [
        /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/,
        "PasswordHash phải là mật khẩu đã băm bằng bcrypt",
      ],
    },

    Role: {
      type: String,
      enum: {
        values: [
          "customer",
          "admin",
          "owner",
          "branch_manager",
          "warehouse_manager",
          "warehouse_staff",
          "shop_owner",
          "shipper",
          "shopOwner",
          "shopowner",
          "warehousestaff",
          "warehouseStaff",
          "warehouseManager",
          "CUSTOMER",
          "ADMIN",
          "OWNER",
          "BRANCH_MANAGER",
          "WAREHOUSE_MANAGER",
          "WAREHOUSE_STAFF",
          "SHOP_OWNER",
          "SHIPPER",
          "SHOPOWNER",
          "WAREHOUSESTAFF",
          "WAREHOUSEMANAGER",
        ],
        message: "Role không hợp lệ",
      },
      required: true,
      default: "customer",
    },

    FullName: {
      type: String,
      required: [true, "Họ tên không được để trống"],
      trim: true,
      validate: {
        /**
         * Kiểm tra họ tên người dùng là chuỗi có độ dài tối đa 25 ký tự
         */
        validator: function (value) {
          return typeof value === "string" && [...value].length <= 25;
        },
        message: "Họ tên không được vượt quá 25 ký tự",
      },
    },

    Status: {
      type: String,
      enum: [
        "active",
        "deactive",
        "locked",
        "warning",
        "ACTIVE",
        "DEACTIVE",
        "LOCKED",
        "WARNING",
      ],
      default: "active",
    },

    Information: {
      type: [informationSchema],
      default: [],
    },

    GoogleId: {
      type: String,
      trim: true,
      /**
       * Bắt buộc phải có GoogleId khi người dùng xác thực qua tài khoản Google
       */
      required: function () {
        return this.AuthProvider === "google";
      },
    },

    Avatar: {
      type: String,
      trim: true,
      default: "",
    },

    AvatarPublicId: {
      type: String,
      default: "",
    },

    DateOfBirth: {
      type: String,
      trim: true,
      default: "",
    },

    Gender: {
      type: String,
      trim: true,
      default: "",
    },

    AuthProvider: {
      type: String,
      enum: ["google", "local"],
      required: true,
      default: "local",
    },

    WarningsCount: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Số lần cảnh cáo phải là số nguyên",
      },
    },

    LastWarning: {
      type: Date,
      default: null,
    },

    MustChangePassword: {
      type: Boolean,
      default: false,
    },

    ShopId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Shop",
      default: null,
    },

    LockHistory: {
      type: [lockRecordSchema],
      default: [],
    },
  },
  {
    timestamps: true,
    collection: "users",

    // Không trả PasswordHash khi chuyển document thành JSON
    toJSON: {
      /**
       * Loại bỏ PasswordHash khỏi dữ liệu người dùng khi chuyển đổi sang JSON
       */
      transform(doc, result) {
        delete result.PasswordHash;
        return result;
      },
    },

    toObject: {
      /**
       * Loại bỏ PasswordHash khỏi dữ liệu người dùng khi chuyển đổi sang plain object
       */
      transform(doc, result) {
        delete result.PasswordHash;
        return result;
      },
    },
  },
);

// GoogleId duy nhất nếu có.
userSchema.index(
  { GoogleId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      GoogleId: { $type: "string" },
    },
  },
);

/**
 * Kiểm tra độ dài, độ phức tạp của mật khẩu mới rồi băm bằng bcrypt và lưu vào PasswordHash
 */
userSchema.methods.setPassword = async function (password) {
  if (
    typeof password !== "string" ||
    [...password].length < 9 ||
    [...password].length > 16
  ) {
    const error = new Error("Mật khẩu phải có từ 9 đến 16 ký tự");
    error.status = 400;
    throw error;
  }

  if (
    !/\p{Lu}/u.test(password) ||
    !/\p{Ll}/u.test(password) ||
    !/[0-9]/.test(password) ||
    !punctuationRegex.test(password) ||
    /\s/u.test(password)
  ) {
    const error = new Error(
      "Mật khẩu phải có chữ hoa, chữ thường, số, dấu câu và không chứa khoảng trắng",
    );
    error.status = 400;
    throw error;
  }

  this.PasswordHash = await bcrypt.hash(password, 12);
};

/**
 * So sánh mật khẩu đầu vào với chuỗi PasswordHash đã băm bằng bcrypt
 */
userSchema.methods.comparePassword = async function (password) {
  if (typeof password !== "string" || !this.PasswordHash) {
    return false;
  }

  return bcrypt.compare(password, this.PasswordHash);
};

/**
 * Tăng số lần cảnh cáo thêm một và cập nhật thời điểm cảnh cáo gần nhất cho người dùng
 */
userSchema.statics.addWarning = function (userId) {
  return this.findByIdAndUpdate(
    userId,
    {
      $inc: { WarningsCount: 1 },
      $currentDate: { LastWarning: true },
    },
    { returnDocument: 'after', runValidators: true },
  );
};

export const User = mongoose.models.User || mongoose.model("User", userSchema);

export default User;
